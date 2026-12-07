// AI failover: knows which AIs are out of their usage limit and until when.
// An AI is out when a call fails with a limit error, or when one of its quota windows is at 100% and has not reset.
// It comes back on its own when the reset time passes, or as soon as one of its calls succeeds again.
'use strict';

const LIMIT_RE = /usage limit|rate[ _-]?limit(?:ed)?|limit reached|hit your (?:[\w-]+\s+){0,3}limit|reached your (?:[\w-]+\s+){0,3}(?:limit|quota)|quota (?:exceeded|exhausted|reached|limit)|exceeded your (?:[\w-]+\s+){0,3}(?:quota|limit|allowance)|(?:out of|no remaining|have no) (?:credits|usage|quota)|resource[_ ]exhausted|too many requests|\b429\b|credit balance is too low/i;
const DEFAULT_OUT_MS = Number(process.env.FAILOVER_DEFAULT_MS) || 60 * 60 * 1000;

const isLimitError = (text) => LIMIT_RE.test(String(text || ''));

// Find when the limit resets in an error message. Falls back to one hour from now.
function parseReset(text, now = Date.now()) {
  const t = String(text || '');
  const stamp = t.match(/\|(\d{10})(?:\d{3})?\b/) || t.match(/resets?(?:_at|At)?["':\s]+(\d{10})\b/);
  if (stamp) { const ms = Number(stamp[1]) * 1000; if (ms > now) return ms; }
  const iso = t.match(/\b(20\d\d-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)/);
  if (iso) { const ms = Date.parse(iso[1]); if (ms > now) return ms; }
  const rel = t.match(/\bin\s+((?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,and]*)+)/i);
  if (rel) {
    const unit = { d: 864e5, h: 36e5, m: 6e4, s: 1e3 };
    let ms = 0;
    for (const [, n, u] of rel[1].matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/gi)) {
      const k = /^d/i.test(u) ? 'd' : /^h/i.test(u) ? 'h' : /^m/i.test(u) ? 'm' : 's';
      ms += Number(n) * unit[k];
    }
    if (ms > 0) return now + ms;
  }
  const clock = t.match(/\b(?:resets?|reset at|try again at|until|available at)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (clock) {
    let h = Number(clock[1]) % 24; const min = Number(clock[2] || 0), ap = (clock[3] || '').toLowerCase();
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    const d = new Date(now); d.setHours(h, min, 0, 0);
    if (d.getTime() <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return now + DEFAULT_OUT_MS;
}

function untilText(until, now = Date.now()) {
  const d = new Date(until);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return until - now > 20 * 36e5 ? d.toLocaleDateString([], { weekday: 'short' }) + ' ' + time : time;
}

function createFailover({ quotaState = {}, now = () => Date.now() } = {}) {
  const marked = new Map(); // id -> { until, reason }

  // The quota window that is full and furthest from resetting, if any.
  function fullWindow(id) {
    let until = 0;
    for (const w of quotaState[id]?.windows || []) {
      if (w.informational || !(w.usedPercent >= 100) || !w.resetsAt) continue;
      const ms = w.resetsAt * 1000;
      if (ms > now() && ms > until) until = ms;
    }
    return until ? { until, reason: 'usage window full' } : null;
  }

  function status(id) {
    const m = marked.get(id);
    if (m && m.until <= now()) marked.delete(id);
    const a = marked.get(id), b = fullWindow(id);
    if (!a && !b) return null;
    return !a ? b : !b ? a : (a.until >= b.until ? a : b);
  }

  return {
    status,
    isOut: (id) => !!status(id),
    markOut(id, until, reason = 'usage limit') { marked.set(id, { until: Math.max(until, now() + 1000), reason: String(reason).slice(0, 200) }); return status(id); },
    // A call failed: if it was a limit error, mark the AI out and return its status.
    fromError(id, message) { return isLimitError(message) ? this.markOut(id, parseReset(message, now()), String(message).split('\n')[0]) : null; },
    clear(id) { marked.delete(id); },
    list(ids) { const out = {}; for (const id of ids) { const s = status(id); if (s) out[id] = s; } return out; },
  };
}

module.exports = { createFailover, isLimitError, parseReset, untilText, LIMIT_RE };
