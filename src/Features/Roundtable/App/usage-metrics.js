const fs = require('fs');
const number = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const epochSeconds = (value) => {
  const n = number(value);
  if (n !== null) return n > 1e12 ? n / 1000 : n;
  if (typeof value === 'string') { const parsed = Date.parse(value) / 1000; return Number.isFinite(parsed) && parsed >= 0 ? parsed : null; }
  return null;
};
function usageFromEvent(id, event) {
  let usage;
  if (id === 'claude' && event.type === 'result') usage = event.usage;
  if (id === 'gpt' && event.type === 'turn.completed') usage = event.usage;
  if (id === 'gemini' && event.event === 'result') usage = event.result?.usage || event.result?.usage_metadata || event.result?.usageMetadata;
  if (!usage) return null;
  return { input: number(usage.input_tokens ?? usage.promptTokenCount ?? usage.prompt_tokens),
    output: number(usage.output_tokens ?? usage.candidatesTokenCount ?? usage.completion_tokens),
    cached: number(usage.cached_input_tokens ?? usage.cache_read_input_tokens ?? usage.cachedContentTokenCount) };
}
function codexWindows(result) {
  const buckets = result.rateLimitsByLimitId || (result.rateLimits ? { codex: result.rateLimits } : {});
  return Object.entries(buckets).flatMap(([id, bucket]) => ['primary', 'secondary'].flatMap((kind) => {
    const window = bucket[kind];
    if (!window || number(window.usedPercent) === null) return [];
    const minutes = number(window.windowDurationMins);
    const name = minutes === 300 ? 'Current session' : minutes === 10080 ? 'This week'
      : (bucket.limitName || (id === 'codex' ? '' : id) || (kind === 'primary' ? 'Short window' : 'Long window'))
        + (minutes ? ' (' + (minutes % 1440 === 0 ? minutes / 1440 + ' days' : minutes % 60 === 0 ? minutes / 60 + ' hours' : minutes + ' min') + ')' : '');
    return [{ label: name.trim(), usedPercent: Math.min(100, window.usedPercent), resetsAt: epochSeconds(window.resetsAt) }];
  }));
}
// Credits left on a ChatGPT/Codex plan, plus any free limit resets the account was granted.
function codexCredits(result) {
  const credits = result.rateLimits?.credits || result.rateLimitsByLimitId?.codex?.credits
    || Object.values(result.rateLimitsByLimitId || {}).find((b) => b?.credits)?.credits;
  const parts = [];
  if (credits?.unlimited) parts.push('Unlimited credits');
  else if (credits && credits.balance != null && Number.isFinite(Number(credits.balance)))
    parts.push(Math.floor(Number(credits.balance)).toLocaleString('en-US') + ' credits left');
  const resets = (result.rateLimitResetCredits?.credits || []).filter((c) => c.status === 'available').length;
  if (resets) parts.push(resets + ' free limit reset' + (resets === 1 ? '' : 's'));
  return parts.length ? parts.join(' · ') : null;
}
// Claude Code reports limits only inside a reply, as a rate_limit_event. Newer CLIs put the numbers in
// unifiedWindows (five_hour, seven_day, ...); older ones sent one top-level utilization.
function claudeQuota(info) {
  if (!info || typeof info !== 'object') return null;
  const pct = (value) => number(value) === null ? null : Math.max(0, Math.min(100, value * 100));
  const reset = (w) => epochSeconds(w.resetsAt ?? w.resets_at);
  const named = { five_hour: 'Current session', seven_day: 'This week' };
  const labelFor = (key) => named[key] || String(key).replace(/^seven_day_/, 'This week, ').replace(/_/g, ' ');
  const windows = [];
  for (const [key, w] of Object.entries(info.unifiedWindows || info.unified_windows || {})) {
    if (!w || pct(w.utilization) === null) continue;
    windows.push({ label: labelFor(key), usedPercent: pct(w.utilization), resetsAt: reset(w) });
  }
  if (!windows.length && pct(info.utilization) !== null) {
    const type = info.rateLimitType || info.rate_limit_type;
    windows.push({ label: type ? labelFor(type) : 'Reported window', usedPercent: pct(info.utilization), resetsAt: reset(info) });
  }
  if (!windows.length) return null;
  const order = (w) => w.label === 'Current session' ? 0 : w.label === 'This week' ? 1 : 2;
  windows.sort((x, y) => order(x) - order(y));
  const overage = info.overageStatus || info.overage_status;
  const credits = !overage ? null : info.isUsingOverage || info.is_using_overage ? 'Using extra usage'
    : overage === 'allowed' ? 'Extra usage available' : 'Extra usage off';
  return { windows, credits };
}
function geminiWindows(result) {
  const found = [];
  function walk(item, label, depth) {
    if (!item || typeof item !== 'object' || depth > 7) return;
    const fraction = number(item.remainingFraction ?? item.remaining_fraction);
    const remainingPercent = number(item.remainingPercent ?? item.remaining_percent ?? item.remaining_percentage);
    const used = number(item.usedPercent ?? item.used_percent ?? item.used_percentage);
    const usedPercent = used ?? (remainingPercent !== null ? 100 - remainingPercent : fraction !== null && fraction <= 1 ? 100 * (1 - fraction) : null);
    if (usedPercent !== null) {
      const time = epochSeconds(item.resetsAt ?? item.resetTime ?? item.reset_time ?? item.reset_at);
      found.push({ label: String(item.displayName || item.modelName || item.model || item.name || label).slice(0, 70),
        usedPercent: Math.max(0, Math.min(100, usedPercent)), resetsAt: time });
      return;
    }
    for (const [key, value] of Object.entries(item)) if (value && typeof value === 'object') walk(value, /^\d+$/.test(key) ? label : key, depth + 1);
  }
  walk(result, 'Model quota', 0);
  const plain = (label) => /five[ -]?hour|5[ -]?hour|session/i.test(label) ? 'Current session' : /week/i.test(label) ? 'This week' : label;
  const rank = (label) => label === 'Current session' ? 0 : label === 'This week' ? 1 : 2;
  return found.map((window) => ({ ...window, label: plain(window.label) }))
    .sort((x, y) => rank(x.label) - rank(y.label)).slice(0, 15);
}
function createUsageLedger(file) {
  let events = [];
  try { events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Usage history is unreadable; original file preserved.'); }
  function record(event) {
    const safe = { id: event.id, purpose: event.purpose || 'reply', durationMs: number(event.durationMs),
      firstTokenMs: number(event.firstTokenMs), input: number(event.input), output: number(event.output), cached: number(event.cached),
      failed: !!event.failed, at: Date.now() };
    fs.appendFileSync(file, JSON.stringify(safe) + '\n'); events.push(safe);
  }
  function totals(ids) {
    return Object.fromEntries(ids.map((id) => {
      const rows = events.filter((event) => event.id === id);
      const reported = rows.filter((event) => event.input !== null || event.output !== null);
      return [id, { calls: rows.length, helperCalls: rows.filter((event) => event.purpose !== 'reply').length,
        failed: rows.filter((event) => event.failed).length, reportedCalls: reported.length,
        input: rows.some((event) => event.input !== null) ? rows.reduce((sum, event) => sum + (event.input || 0), 0) : null,
        output: rows.some((event) => event.output !== null) ? rows.reduce((sum, event) => sum + (event.output || 0), 0) : null,
        cached: rows.some((event) => event.cached !== null) ? rows.reduce((sum, event) => sum + (event.cached || 0), 0) : null,
        lastDurationMs: rows.at(-1)?.durationMs ?? null, firstTokenMs: rows.at(-1)?.firstTokenMs ?? null }];
    }));
  }
  return { record, totals };
}
module.exports = { usageFromEvent, codexWindows, codexCredits, claudeQuota, geminiWindows, createUsageLedger };
