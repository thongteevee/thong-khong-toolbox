const fs = require('fs');
const number = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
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
    return [{ label: (bucket.limitName || id) + ' ' + (window.windowDurationMins ? window.windowDurationMins + ' min' : kind),
      usedPercent: Math.min(100, window.usedPercent), resetsAt: number(window.resetsAt) }];
  }));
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
      const reset = item.resetsAt ?? item.resetTime ?? item.reset_time ?? item.reset_at;
      const time = typeof reset === 'number' ? reset > 1e12 ? reset / 1000 : reset : typeof reset === 'string' ? Date.parse(reset) / 1000 : null;
      found.push({ label: String(item.displayName || item.modelName || item.model || item.name || label).slice(0, 70),
        usedPercent: Math.max(0, Math.min(100, usedPercent)), resetsAt: Number.isFinite(time) ? time : null });
      return;
    }
    for (const [key, value] of Object.entries(item)) if (value && typeof value === 'object') walk(value, /^\d+$/.test(key) ? label : key, depth + 1);
  }
  walk(result, 'Model quota', 0);
  return found.slice(0, 15);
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
module.exports = { usageFromEvent, codexWindows, geminiWindows, createUsageLedger };
