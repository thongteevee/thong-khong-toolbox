(function (root) {
  function formatQuota(quota) {
    if (!quota?.windows?.length) return quota?.status || 'Quota not checked yet.';
    const now = Date.now();
    return quota.windows.map((window) => {
      const hasReset = typeof window.resetsAt === 'number' && window.resetsAt > 0;
      const passed = hasReset && window.resetsAt * 1000 <= now;
      const reset = hasReset ? ' · ' + (passed ? 'reset' : 'resets ' + new Date(window.resetsAt * 1000).toLocaleString()) : '';
      return window.label + ': ' + (passed ? 0 : Math.round(window.usedPercent)) + '% used' + reset;
    }).join('\n') + (quota.credits ? '\n' + quota.credits : '') + (quota.stale ? '\nLast known limits; refresh unavailable.' : '');
  }
  // "Resets at 7:50 AM" today, "Resets Wednesday 2:00 PM" this week, otherwise a date.
  function resetText(seconds, now = Date.now()) {
    if (typeof seconds !== 'number' || seconds <= 0) return '';
    const when = new Date(seconds * 1000), time = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (when.getTime() <= now) return 'Has reset since this reading';
    if (when.toDateString() === new Date(now).toDateString()) return 'Resets at ' + time;
    const day = when.getTime() - now < 6.5 * 864e5 ? when.toLocaleDateString([], { weekday: 'long' })
      : when.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return 'Resets ' + day + ' ' + time;
  }
  function el(tag, className, text) {
    const node = document.createElement(tag); if (className) node.className = className;
    if (text != null) node.textContent = text; return node;
  }
  function renderLimits(target, quota) {
    const now = Date.now();
    if (!quota?.windows?.length) { target.append(el('div', 'usage-note', quota?.status || 'Limits not checked yet.')); return; }
    for (const window of quota.windows) {
      const passed = typeof window.resetsAt === 'number' && window.resetsAt > 0 && window.resetsAt * 1000 <= now;
      const used = passed ? 0 : Math.max(0, Math.min(100, Math.round(window.usedPercent)));
      const block = el('div', 'usage-limit');
      const head = el('div', 'usage-limit-head');
      head.append(el('span', 'usage-limit-name', window.label), el('span', 'usage-limit-pct', passed ? 'reset' : used + '% used'));
      const bar = el('div', 'usage-bar'); bar.setAttribute('role', 'meter');
      bar.setAttribute('aria-label', window.label); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
      bar.setAttribute('aria-valuenow', String(used));
      const fill = el('i'); fill.style.width = used + '%'; if (used >= 90) fill.className = 'high'; bar.append(fill);
      block.append(head, bar);
      const reset = resetText(window.resetsAt, now); if (reset) block.append(el('div', 'usage-limit-reset', reset));
      target.append(block);
    }
    if (quota.credits) target.append(el('div', 'usage-credits', quota.credits));
    if (quota.stale) target.append(el('div', 'usage-note', 'Last known limits; refresh unavailable.'));
    else if (quota.checkedAt && now - quota.checkedAt > 10 * 60000)
      target.append(el('div', 'usage-note', 'As of ' + new Date(quota.checkedAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })));
  }
  function mount({ api, participants, refreshTopics }) {
    let updating = false;
    const rows = document.querySelector('#usageRows');
    const status = document.createElement('div'); status.className = 'small'; status.setAttribute('role', 'status');
    rows.after(status);
    const controls = new Map();
    function rowFor(participant) {
      if (controls.has(participant.id)) return controls.get(participant.id);
      if (!controls.size) rows.replaceChildren();
      const row = document.createElement('details'); row.className = 'usage-row';
      const summary = document.createElement('summary');
      const name = document.createElement('b'); name.textContent = participant.name; name.style.color = participant.color;
      const balance = document.createElement('span'); balance.className = 'usage-balance';
      const details = document.createElement('div'); details.className = 'usage-details';
      summary.append(name, balance); row.append(summary, details); rows.append(row);
      const fields = { summary, balance, details };
      controls.set(participant.id, fields);
      return fields;
    }
    const lastSignatures = new Map();
    async function refresh() {
      if (updating || document.visibilityState !== 'visible') return;
      updating = true;
      try {
        const usage = await api('/api/usage');
        status.textContent = '';
        // failover: tell the page who is out of their limit
        root.dispatchEvent?.(new CustomEvent('rt-out', { detail: usage.out || {} }));
        const now = Date.now();
        for (const participant of participants) {
          const totals = usage.totals[participant.id] || {};
          const { summary, balance, details } = rowFor(participant);
          const quota = usage.quotas[participant.id];
          const first = quota?.windows?.[0], firstPassed = typeof first?.resetsAt === 'number' && first.resetsAt > 0 && first.resetsAt * 1000 <= now;
          const out = usage.out?.[participant.id];
          const balanceText = out ? 'out until ' + new Date(out.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
            : first ? (firstPassed ? 0 : Math.round(first.usedPercent)) + '% used' : quota?.credits || ((totals.calls || 0) + ' calls' + (typeof totals.input === 'number' && typeof totals.output === 'number' ? ' · ' + (totals.input + totals.output).toLocaleString() + ' tokens' : ''));
          const summaryTitle = formatQuota(quota);
          const tokens = totals.input == null && totals.output == null ? 'Tokens not reported'
            : (totals.input == null ? '?' : Number(totals.input).toLocaleString()) + ' in / '
              + (totals.output == null ? '?' : Number(totals.output).toLocaleString()) + ' out'
              + (totals.cached ? ' · ' + Number(totals.cached).toLocaleString() + ' cached' : '')
              + (totals.reportedCalls < totals.calls ? ' (partial)' : '');
          const time = typeof totals.lastDurationMs === 'number' ? ' · last ' + (totals.lastDurationMs / 1000).toFixed(1) + 's' : '';
          const noteText = (totals.calls || 0) + ' calls (' + (totals.helperCalls || 0) + ' helpers) · ' + tokens + time;
          // Optimization: cache rendered signature (including minute-rounded reset countdowns) per participant so
          // 5-second background polls skip full details.replaceChildren() DOM reconstruction when nothing visually changed.
          /* Old unconditional DOM rebuild on every 5s poll:
          balance.textContent = first ? (firstPassed ? 0 : Math.round(first.usedPercent)) + '% used' : (totals.calls || 0) + ' calls';
          summary.title = formatQuota(quota);
          ...
          details.replaceChildren();
          renderLimits(details, quota);
          details.append(el('div', 'usage-note', (totals.calls || 0) + ' calls (' + (totals.helperCalls || 0) + ' helpers) · ' + tokens + time));
          */
          const resetBuckets = (quota?.windows || []).map((w) => [w.label, w.usedPercent, w.resetsAt, typeof w.resetsAt === 'number' ? Math.max(0, Math.round((w.resetsAt * 1000 - now) / 60000)) : null]);
          const sig = JSON.stringify([balanceText, summaryTitle, noteText, quota?.plan, quota?.credits, quota?.note, resetBuckets]);
          if (lastSignatures.get(participant.id) === sig) continue;
          lastSignatures.set(participant.id, sig);
          balance.textContent = balanceText;
          summary.title = summaryTitle;
          details.replaceChildren();
          renderLimits(details, quota);
          details.append(el('div', 'usage-note', noteText));
        }
      } catch {
        if (!controls.size) rows.replaceChildren();
        status.textContent = controls.size ? 'Showing the last available usage.' : 'Usage unavailable. Try refresh.';
      }
      finally { updating = false; }
    }
    async function refreshLimits() {
      const button = document.querySelector('#refreshUsage'); button.disabled = true;
      try { await api('/api/usage/refresh', { method: 'POST' }); await refresh(); }
      catch { status.textContent = 'Could not refresh account limits.'; }
      finally { button.disabled = false; }
    }
    document.querySelector('#refreshUsage').onclick = refreshLimits;
    refresh(); refreshLimits();
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      refresh();
      if (!document.querySelector('#chatList input')) refreshTopics().catch(() => {});
    }, 5000);
    const quotaTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshLimits(); }, 60000);
    // polls skip hidden tabs, so catch up as soon as the tab is shown again
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    root.addEventListener('pagehide', () => { clearInterval(timer); clearInterval(quotaTimer); document.removeEventListener('visibilitychange', onVisible); });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { formatQuota, resetText };
  else root.RoundtableUsage = { mount };
})(typeof window !== 'undefined' ? window : globalThis);
