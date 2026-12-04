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

  function buildActions(tool) {
    const actions = el('div', 'tool-actions');
    if (local === false) return actions; // install, sign-in and keys are changed on this PC only
    if (!tool.installed && tool.canAutoInstall) {
      const isScript = tool.installKind === 'script';
      const installBtn = el('button', 'btn-primary', tool.canLogin ? 'Install & Sign in' : 'Install');
      installBtn.onclick = async () => {
        if (isScript && typeof window !== 'undefined' && window.rtDialog) {
          const ok = await window.rtDialog.confirm({
            title: `Install ${tool.name}`,
            message: `Run this official installer command? Docs: ${tool.docsUrl || ''}`,
            detail: tool.installCommand || '',
            confirmText: 'Run installer',
          });
          if (!ok) return;
        }
        installBtn.disabled = true;
        await runAction(`Installing ${tool.name}…`, async () => {
          await api(`/api/tools/${tool.id}/install`, { method: 'POST', body: isScript ? { confirmScript: true } : {} });
          if (tool.canLogin) await api(`/api/tools/${tool.id}/login`, { method: 'POST' });
        });
        installBtn.disabled = false;
      };
      actions.append(installBtn);
    } else if (tool.installed && tool.canLogin) {
      const loginBtn = el('button', 'btn-secondary', 'Sign in');
      loginBtn.onclick = () => runAction(`Opening sign-in for ${tool.name}…`, () => api(`/api/tools/${tool.id}/login`, { method: 'POST' }));
      actions.append(loginBtn);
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
      card.append(head, el('div', 'tool-note small', tool.freeNote || ''), buildActions(tool));
      if (local !== false) card.append(buildKeyRow(tool));
      listEl.append(card);
    }
  }

  return { refresh };
}
