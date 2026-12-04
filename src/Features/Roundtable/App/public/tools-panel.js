// Self-contained Roundtable webapp module for managing AI CLIs (one-click install/login),
// BYOK API keys, and the global or per-AI CLI <-> API connection switch.
export function mount(root, { api, onStatusChange } = {}) {
  if (!root || typeof api !== 'function') return { refresh: async () => {} };

  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  const stateEl = el('div', 'tools-status small', '');
  const modeWrap = el('div', 'tools-global-mode');
  const listEl = el('div', 'tools-list');
  root.replaceChildren(modeWrap, stateEl, listEl);

  let local = true;
  async function runAction(statusMessage, fn) {
    stateEl.textContent = statusMessage;
    try {
      await fn();
      await refresh();
      onStatusChange?.();
    } catch (error) {
      stateEl.textContent = error.message || 'Action failed.';
    }
  }

  async function refresh() {
    stateEl.textContent = 'Checking AI tools and API settings…';
    try {
      const data = await api('/api/tools');
      local = data.local;
      renderGlobalMode(data.connectionMode || 'cli');
      renderTools(data.tools || []);
      stateEl.textContent = local === false ? 'Open Roundtable on this PC to install AIs, sign in or change API keys.' : '';
    } catch (error) {
      stateEl.textContent = error.message || 'Could not load tools status.';
    }
  }

  // Switching every AI to API keys at once would stop the ones without a key, so this only shows while it is on.
  // Per-AI CLI / API switches are on each card.
  function renderGlobalMode(mode) {
    modeWrap.replaceChildren();
    if (mode !== 'api') return;
    const label = el('span', 'tools-mode-label', 'Every AI without its own setting uses an API key: ');
    const cliBtn = el('button', mode === 'cli' ? 'btn-toggle on' : 'btn-toggle', 'Use sign-ins');
    const apiBtn = el('button', mode === 'api' ? 'btn-toggle on' : 'btn-toggle', 'Use API keys');
    const setMode = (next) => {
      if (next !== mode) runAction(`Switching default mode to ${next.toUpperCase()}…`, () => api('/api/keys/mode', { method: 'PUT', body: { mode: next } }));
    };
    cliBtn.onclick = () => setMode('cli');
    apiBtn.onclick = () => setMode('api');
    modeWrap.append(label, cliBtn, apiBtn);
  }

  async function runToolStream(tool, action, body, ui) {
    const { box, label, pctEl, barFill, logEl } = ui;
    box.hidden = false;
    box.classList.remove('err');
    label.textContent = `${action === 'update' ? 'Updating' : 'Installing'} ${tool.name}…`;
    pctEl.textContent = '5%';
    barFill.style.width = '5%';
    logEl.textContent = '';

    const canFetch = typeof window !== 'undefined' && typeof window.fetch === 'function';
    if (!canFetch) {
      await api(`/api/tools/${tool.id}/${action}`, { method: 'POST', body });
      pctEl.textContent = '100%';
      barFill.style.width = '100%';
      return;
    }

    const res = await window.fetch(`/api/tools/${tool.id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, stream: true }),
    });
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || res.statusText || 'Request failed');
    }
    if (!res.body) {
      await res.json().catch(() => ({}));
      pctEl.textContent = '100%';
      barFill.style.width = '100%';
      return;
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const lines = [];
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const raw = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!raw) continue;
        let ev;
        try { ev = JSON.parse(raw); } catch { continue; }
        if (ev.type === 'progress') {
          if (typeof ev.percent === 'number') {
            pctEl.textContent = `${Math.round(ev.percent)}%`;
            barFill.style.width = `${Math.max(4, Math.min(100, ev.percent))}%`;
          }
          if (ev.message) label.textContent = ev.message;
        } else if (ev.type === 'log' && ev.line) {
          lines.push(ev.line);
          if (lines.length > 30) lines.shift();
          logEl.textContent = lines.join('\n');
          logEl.scrollTop = logEl.scrollHeight;
        } else if (ev.type === 'error') {
          throw new Error(ev.error || 'Operation failed.');
        }
      }
    }
    pctEl.textContent = '100%';
    barFill.style.width = '100%';
  }

  function buildActions(tool, progressUi) {
    const actions = el('div', 'tool-actions');
    if (local === false) return actions; // install, sign-in and keys are changed on this PC only
    const runPackageAction = async (action, btn) => {
      const isScript = tool.installKind === 'script' && (action === 'install' || tool.updateCommand === tool.installCommand);
      if (isScript && typeof window !== 'undefined' && window.rtDialog) {
        const ok = await window.rtDialog.confirm({
          title: `${action === 'update' ? 'Update' : 'Install'} ${tool.name}`,
          message: `Run this official command? Docs: ${tool.docsUrl || ''}`,
          detail: (action === 'update' ? tool.updateCommand : tool.installCommand) || '',
          confirmText: action === 'update' ? 'Run update' : 'Run installer',
        });
        if (!ok) return;
      }
      btn.disabled = true;
      stateEl.textContent = `${action === 'update' ? 'Updating' : 'Installing'} ${tool.name}…`;
      try {
        await runToolStream(tool, action, isScript ? { confirmScript: true } : {}, progressUi);
        if (action === 'install' && tool.canLogin) await api(`/api/tools/${tool.id}/login`, { method: 'POST' });
        await refresh();
        onStatusChange?.();
      } catch (error) {
        progressUi.box.hidden = false;
        progressUi.box.classList.add('err');
        progressUi.label.textContent = error.message || `${action} failed.`;
        stateEl.textContent = error.message || 'Action failed.';
        btn.disabled = false;
      }
    };
    if (!tool.installed && tool.canAutoInstall) {
      const installBtn = el('button', 'btn-primary', tool.canLogin ? 'Install & Sign in' : 'Install');
      installBtn.onclick = () => runPackageAction('install', installBtn);
      actions.append(installBtn);
    } else {
      if (tool.installed && tool.canLogin) {
        const loginBtn = el('button', 'btn-secondary', 'Sign in');
        loginBtn.onclick = () => runAction(`Opening sign-in for ${tool.name}…`, () => api(`/api/tools/${tool.id}/login`, { method: 'POST' }));
        actions.append(loginBtn);
      }
      if (tool.installed && tool.canAutoInstall) {
        const updateBtn = el('button', 'btn-secondary', 'Update');
        updateBtn.title = tool.updateCommand || tool.installCommand || 'Update CLI to latest';
        updateBtn.onclick = () => runPackageAction('update', updateBtn);
        actions.append(updateBtn);
      }
    }

    const cliToggle = el('button', tool.mode === 'cli' ? 'btn-mini on' : 'btn-mini', 'Account');
    const apiToggle = el('button', tool.mode === 'api' ? 'btn-mini on' : 'btn-mini', 'API key');
    cliToggle.title = 'Use the AI\'s own command-line tool and your account sign-in';
    apiToggle.title = 'Call the AI\'s API with your key instead (no file tools)';
    const switchMode = (next) => runAction(`Setting ${tool.name} to ${next.toUpperCase()}…`, () => api(`/api/keys/${tool.id}`, { method: 'PUT', body: { mode: next } }));
    cliToggle.onclick = () => switchMode('cli');
    apiToggle.onclick = () => switchMode('api');
    actions.append(cliToggle, apiToggle);

    if (tool.docsUrl) {
      const docsLink = el('a', 'tool-docs', 'Docs');
      docsLink.href = tool.docsUrl;
      docsLink.target = '_blank';
      docsLink.rel = 'noopener noreferrer';
      actions.append(docsLink);
    }
    return actions;
  }

  function buildKeyRow(tool) {
    const keyRow = el('div', 'tool-key-row');
    const keyInput = el('input');
    keyInput.type = 'password';
    keyInput.autocomplete = 'off';
    keyInput.placeholder = tool.keyHint ? `Saved (${tool.keyHint})` : (tool.placeholder || 'Optional API key');
    const urlInput = el('input');
    urlInput.type = 'url';
    urlInput.value = tool.baseUrl || '';
    urlInput.placeholder = 'Optional custom base URL (e.g. http://127.0.0.1:11434/v1)';

    const saveBtn = el('button', 'btn-mini', 'Save');
    saveBtn.onclick = () => runAction(`Saving ${tool.name} settings…`, async () => {
      await api(`/api/keys/${tool.id}`, {
        method: 'PUT',
        body: {
          ...(keyInput.value.trim() ? { key: keyInput.value.trim() } : {}),
          baseUrl: urlInput.value.trim(),
        },
      });
      keyInput.value = '';
    });

    const clearBtn = el('button', 'btn-mini', 'Clear');
    clearBtn.onclick = () => runAction(`Clearing ${tool.name} API key…`, () => api(`/api/keys/${tool.id}`, { method: 'DELETE' }));
    const onEnterSave = (event) => { if (event.key === 'Enter') { event.preventDefault(); saveBtn.click(); } };
    keyInput.onkeydown = onEnterSave;
    urlInput.onkeydown = onEnterSave;
    keyRow.append(keyInput, urlInput, saveBtn, clearBtn);
    return keyRow;
  }

  function buildProgressBox() {
    const box = el('div', 'tool-progress');
    box.hidden = true;
    const head = el('div', 'tool-progress-head');
    const label = el('span', 'tool-progress-label', '');
    const pctEl = el('span', 'tool-progress-pct', '');
    head.append(label, pctEl);
    const bar = el('div', 'tool-progress-bar');
    const barFill = el('i');
    bar.append(barFill);
    const logEl = el('pre', 'tool-progress-log', '');
    box.append(head, bar, logEl);
    return { box, label, pctEl, barFill, logEl };
  }

  function renderTools(tools) {
    listEl.replaceChildren();
    for (const tool of tools) {
      const card = el('div', 'tool-card');
      const head = el('div', 'tool-head');
      const badge = el('span', tool.installed ? 'tool-badge ok' : 'tool-badge missing', tool.installed ? 'Installed' : 'Not installed');
      head.append(el('strong', 'tool-name', tool.name), badge);
      if (!tool.inChat) {
        const soon = el('span', 'tool-badge soon', 'Not in chats yet');
        soon.title = 'You can install and sign in now. It joins chats once Roundtable has checked it answers safely (read-only).';
        head.append(soon);
      }
      const progressUi = buildProgressBox();
      card.append(head, el('div', 'tool-note small', tool.freeNote || ''), buildActions(tool, progressUi), progressUi.box);
      if (local !== false) card.append(buildKeyRow(tool));
      listEl.append(card);
    }
  }

  return { refresh };
}
