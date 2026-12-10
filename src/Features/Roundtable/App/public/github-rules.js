// Settings → AI tools → "Skills and rules from GitHub": paste a repo, pick its rule files, install them for every chat.
export function mount(root, { api, confirmDialog = (t) => Promise.resolve(window.confirm(t)) } = {}) {
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const form = el('form', 'gh-form');
  const input = el('input'); input.type = 'text'; input.placeholder = 'github.com/owner/repo'; input.setAttribute('aria-label', 'GitHub repo');
  const look = el('button', 'btn-primary', 'Look'); look.type = 'submit';
  form.append(input, look);
  const status = el('div', 'small'); status.setAttribute('role', 'status');
  const found = el('div', 'gh-found');
  const listHead = el('div', 'gh-sub', 'Installed');
  const list = el('div', 'gh-list');
  root.replaceChildren(form, status, found, listHead, list);
  let local = true;

  async function refresh() {
    try {
      const data = await api('/api/rules');
      local = data.local !== false;
      form.hidden = !local;
      if (!local) status.textContent = 'Open Roundtable on this PC to install or change rules.';
      renderList(data.rules || []);
    } catch (e) { status.textContent = e.message; }
  }

  function renderList(rules) {
    listHead.hidden = !rules.length;
    list.replaceChildren(...rules.map((r) => {
      const row = el('div', 'gh-row' + (r.enabled ? '' : ' off'));
      const name = el('div', 'gh-name');
      name.append(el('b', '', r.repo), el('span', 'small', ' · ' + r.path));
      name.title = r.firstLine;
      row.append(name);
      if (local) {
        const toggle = el('button', '', r.enabled ? 'Turn off' : 'Turn on');
        toggle.onclick = () => act(() => api('/api/rules/' + r.id, { method: 'PATCH', body: { enabled: !r.enabled } }));
        const remove = el('button', '', 'Remove');
        remove.onclick = async () => { if (await confirmDialog(`Remove ${r.path} from ${r.repo}?`)) act(() => api('/api/rules/' + r.id, { method: 'DELETE' })); };
        row.append(toggle, remove);
      }
      return row;
    }));
  }

  async function act(fn) { try { const d = await fn(); renderList(d.rules || []); status.textContent = ''; } catch (e) { status.textContent = e.message; } }

  form.onsubmit = async (e) => {
    e.preventDefault();
    if (!input.value.trim()) return;
    look.disabled = true; status.textContent = 'Looking at the repo…'; found.replaceChildren();
    try {
      const p = await api('/api/rules/preview', { method: 'POST', body: { url: input.value } });
      status.textContent = '';
      const head = el('div', 'gh-head');
      const link = el('a', '', p.repo.fullName); link.href = p.repo.url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      head.append(link, el('span', 'small', ` · ★ ${p.repo.stars.toLocaleString()} · ${p.repo.license || 'no license'}`));
      found.append(head);
      if (p.repo.description) found.append(el('div', 'small', p.repo.description));
      if (!p.files.length) { found.append(el('div', 'small', 'No agent rule or skill files found (AGENTS.md, CLAUDE.md, GEMINI.md, DESIGN.md, SKILL.md).')); return; }
      const boxes = p.files.map((f, i) => {
        const label = el('label', 'gh-file');
        const box = el('input'); box.type = 'checkbox'; box.value = f.path; box.checked = i === 0 || /(^|\/)AGENTS\.md$/i.test(f.path);
        const text = el('div');
        text.append(el('b', '', f.path), el('pre', 'gh-pre', f.preview.trim().split('\n').slice(0, 5).join('\n')));
        label.append(box, text);
        found.append(label);
        return box;
      });
      found.append(el('div', 'small', 'Installed files are added to every chat as rules, up to 40,000 characters in all. They are only read, never run.'));
      const install = el('button', 'btn-primary', 'Install');
      install.onclick = async () => {
        const paths = boxes.filter((b) => b.checked).map((b) => b.value);
        if (!paths.length) { status.textContent = 'Pick at least one file.'; return; }
        install.disabled = true; status.textContent = 'Installing…';
        try {
          const d = await api('/api/rules', { method: 'POST', body: { url: input.value, paths } });
          renderList(d.rules || []); found.replaceChildren(); input.value = '';
          status.textContent = `Installed ${d.installed.length} file${d.installed.length === 1 ? '' : 's'} from ${p.repo.fullName}.`;
        } catch (err) { status.textContent = err.message; install.disabled = false; }
      };
      found.append(install);
    } catch (err) { status.textContent = err.message; }
    finally { look.disabled = false; }
  };

  refresh();
  return { refresh };
}
