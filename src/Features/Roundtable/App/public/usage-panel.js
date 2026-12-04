(function (root) {
  function formatQuota(quota) {
    if (!quota?.windows?.length) return quota?.status || 'Quota not checked yet.';
    return quota.windows.map((window) => {
      const reset = typeof window.resetsAt === 'number' ? ' · resets ' + new Date(window.resetsAt * 1000).toLocaleString() : '';
      return window.label + ': ' + Math.round(window.usedPercent) + '% used' + reset;
    }).join('\n') + (quota.stale ? '\nLast known limits; refresh unavailable.' : '');
  }
  function mount({ api, participants, refreshTopics }) {
    let updating = false;
    async function refresh() {
      if (updating || document.visibilityState !== 'visible') return;
      updating = true;
      try {
        const usage = await api('/api/usage');
        const rows = document.querySelector('#usageRows'); rows.replaceChildren();
        for (const participant of participants) {
          const totals = usage.totals[participant.id] || {};
          const row = document.createElement('div'); row.className = 'usage-row';
          const name = document.createElement('b'); name.textContent = participant.name; name.style.color = participant.color;
          const details = document.createElement('div'); details.className = 'usage-details';
          const tokens = totals.input == null && totals.output == null ? 'Tokens not reported'
            : (totals.input == null ? '?' : Number(totals.input).toLocaleString()) + ' in / '
              + (totals.output == null ? '?' : Number(totals.output).toLocaleString()) + ' out'
              + (totals.cached ? ' · ' + Number(totals.cached).toLocaleString() + ' cached' : '')
              + (totals.reportedCalls < totals.calls ? ' (partial)' : '');
          const time = typeof totals.lastDurationMs === 'number' ? ' · last ' + (totals.lastDurationMs / 1000).toFixed(1) + 's' : '';
          details.textContent = formatQuota(usage.quotas[participant.id]) + '\n'
            + (totals.calls || 0) + ' calls (' + (totals.helperCalls || 0) + ' helpers) · ' + tokens + time;
          row.append(name, details); rows.append(row);
        }
      } catch { document.querySelector('#usageRows').textContent = 'Usage unavailable. Retry refresh.'; }
      finally { updating = false; }
    }
    async function refreshLimits() {
      const button = document.querySelector('#refreshUsage'); button.disabled = true;
      try { await api('/api/usage/refresh', { method: 'POST' }); await refresh(); }
      catch { document.querySelector('#usageRows').textContent = 'Could not refresh usage.'; }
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
    root.addEventListener('pagehide', () => { clearInterval(timer); clearInterval(quotaTimer); });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { formatQuota };
  else root.RoundtableUsage = { mount };
})(typeof window !== 'undefined' ? window : globalThis);
