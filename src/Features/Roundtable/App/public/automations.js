// Automations page: scheduled jobs (list, editor, Run now, pause) and their run history.
// Talks to /api/automations (automations.js on the server). Jobs only read and answer.
(function (root) {
  const KINDS = [['daily', 'Every day'], ['weekdays', 'Weekdays'], ['weekly', 'Once a week'], ['hourly', 'Every few hours']];
  const MODES = [['auto', 'Automatic'], ['best', 'Best single AI'], ['panel', 'Panel'], ['everyone', 'Everyone'], ['parallel', 'Parallel']];
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const STATUS = { done: 'done', failed: 'failed', stopped: 'stopped', cancelled: 'cancelled', skipped: 'skipped' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function when(ms, now = Date.now()) {
    if (!ms) return '';
    const d = new Date(ms), today = new Date(now); today.setHours(0, 0, 0, 0);
    const day = Math.round((new Date(ms).setHours(0, 0, 0, 0) - today) / 86400000);
    const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    if (day === 0) return 'today ' + time;
    if (day === 1) return 'tomorrow ' + time;
    if (day === -1) return 'yesterday ' + time;
    return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) + ' ' + time;
  }

  function mount({ api, openChat, showDrawer, hideDrawer }) {
    const page = document.querySelector('#autoPage');
    const body = page.querySelector('.rt-body');
    const pauseBtn = page.querySelector('#autoPause');
    let state = null, editing = null, timer = 0;

    body.innerHTML = `
      <div class="small">Jobs run in the background while you are not using a chat, and wait when every AI is near its usage limit.
        They only read and answer: nothing is sent, bought or deleted. Results go to chats in the <b>Automations</b> project.
        Write <code>{today}</code> in a prompt for today's date.</div>
      <div class="auto-bar"><button type="button" class="primary" id="autoNew">New job</button><span class="small" id="autoState" role="status"></span></div>
      <form class="auto-edit" id="autoEdit" hidden>
        <label>Name<input type="text" name="name" maxlength="80" placeholder="Morning news brief" required></label>
        <label>What should the AIs do?<textarea name="prompt" rows="4" maxlength="8000" placeholder="Summarize what changed in AI research this week, for {today}. Lead with what matters most." required></textarea></label>
        <div class="grid3">
          <label>Repeat<select name="kind">${KINDS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
          <label>Time<input type="time" name="time" value="08:00" required></label>
          <label data-for="weekly">Day<select name="day">${DAYS.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></label>
          <label data-for="hourly">Every (hours)<input type="number" name="every" min="1" max="24" value="6"></label>
        </div>
        <div class="grid3">
          <label>Who answers<select name="mode">${MODES.map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
          <label>Stop a run after (min)<input type="number" name="maxMinutes" min="1" max="60" value="10"></label>
          <label>Runs per month, at most<input type="number" name="monthlyRuns" min="1" max="1000" value="62"></label>
        </div>
        <div class="small" id="autoErr" role="alert"></div>
        <div class="auto-actions"><button type="submit" class="primary" id="autoSave">Save job</button><button type="button" class="btn" id="autoCancel">Cancel</button></div>
      </form>
      <section><div class="label">Jobs</div><div class="auto-jobs" id="autoJobs"></div></section>
      <section><div class="label">Recent runs</div><div class="auto-runs" id="autoRuns"></div></section>`;

    const form = body.querySelector('#autoEdit');
    const field = (n) => form.elements[n];
    const syncKind = () => form.querySelectorAll('[data-for]').forEach((el) => { el.hidden = el.dataset.for !== field('kind').value; });
    field('kind').onchange = syncKind;

    function edit(job) {
      editing = job || null;
      form.hidden = false;
      const s = job?.schedule || {};
      field('name').value = job?.name || '';
      field('prompt').value = job?.prompt || '';
      field('kind').value = s.kind || 'daily';
      field('time').value = s.time || '08:00';
      field('day').value = String(s.day ?? 1);
      field('every').value = String(s.every ?? 6);
      field('mode').value = job?.mode || 'auto';
      field('maxMinutes').value = String(job?.budget?.maxMinutes ?? 10);
      field('monthlyRuns').value = String(job?.budget?.monthlyRuns ?? 62);
      body.querySelector('#autoSave').textContent = job ? 'Save changes' : 'Create job';
      body.querySelector('#autoErr').textContent = '';
      syncKind();
      field('name').focus();
    }
    function closeEditor() { editing = null; form.hidden = true; }

    form.onsubmit = async (e) => {
      e.preventDefault();
      const payload = {
        name: field('name').value, prompt: field('prompt').value, mode: field('mode').value,
        schedule: { kind: field('kind').value, time: field('time').value, day: Number(field('day').value), every: Number(field('every').value) },
        budget: { maxMinutes: Number(field('maxMinutes').value), monthlyRuns: Number(field('monthlyRuns').value) },
      };
      const save = body.querySelector('#autoSave'); save.disabled = true;
      try {
        if (editing) await api('/api/automations/jobs/' + editing.id, { method: 'PATCH', body: payload });
        else await api('/api/automations/jobs', { method: 'POST', body: payload });
        closeEditor(); await refresh();
      } catch (error) { body.querySelector('#autoErr').textContent = error.message; }
      finally { save.disabled = false; }
    };
    body.querySelector('#autoCancel').onclick = closeEditor;
    body.querySelector('#autoNew').onclick = () => edit(null);

    async function act(job, what) {
      try {
        if (what === 'run') await api('/api/automations/jobs/' + job.id + '/run', { method: 'POST' });
        else if (what === 'toggle') await api('/api/automations/jobs/' + job.id, { method: 'PATCH', body: { enabled: !job.enabled } });
        else if (what === 'edit') return edit(job);
        else if (what === 'open') { hideDrawer(); return openChat(job.chatId); }
        else if (what === 'delete') {
          const ok = window.rtDialog
            ? await window.rtDialog.confirm({ title: 'Delete job', message: `Delete "${job.name}"? Its chat and run history are kept.`, confirmText: 'Delete', danger: true })
            : true;
          if (!ok) return;
          await api('/api/automations/jobs/' + job.id, { method: 'DELETE' });
          if (editing?.id === job.id) closeEditor();
        }
        await refresh();
      } catch (error) { body.querySelector('#autoState').textContent = error.message; }
    }

    function renderJobs() {
      const box = body.querySelector('#autoJobs');
      if (!state.jobs.length) { box.innerHTML = '<div class="auto-empty">No jobs yet. A job is a prompt the AIs answer on a schedule, like a morning digest or a weekly review.</div>'; return; }
      box.replaceChildren(...state.jobs.map((job) => {
        const row = document.createElement('div'); row.className = 'auto-job' + (job.enabled ? '' : ' off');
        const led = job.running ? 'live' : job.enabled && !state.paused ? 'on' : '';
        const last = job.lastRun ? `last ${when(job.lastRun.at)} <span class="pill s-${esc(job.lastRun.status)}">${esc(STATUS[job.lastRun.status] || job.lastRun.status)}</span>` : 'not run yet';
        const next = job.running ? 'running now' : job.queued ? 'waiting for a free AI' : !job.enabled ? 'off' : state.paused ? 'paused' : 'next ' + when(job.nextRun);
        row.innerHTML = `<span class="led ${led}"></span>
          <div class="auto-main"><div class="auto-name"></div><div class="auto-meta">${esc(job.scheduleText)} · ${esc(next)} · ${last}</div></div>
          <div class="auto-acts">
            <button type="button" data-a="run" ${job.running || job.queued ? 'disabled' : ''}>Run now</button>
            ${job.chatId ? '<button type="button" data-a="open">Results</button>' : ''}
            <button type="button" data-a="edit">Edit</button>
            <button type="button" data-a="toggle">${job.enabled ? 'Turn off' : 'Turn on'}</button>
            <button type="button" data-a="delete" aria-label="Delete ${esc(job.name)}">Delete</button>
          </div>`;
        row.querySelector('.auto-name').textContent = job.name;
        row.querySelector('.auto-name').title = job.prompt;
        row.querySelectorAll('[data-a]').forEach((b) => { b.onclick = () => act(job, b.dataset.a); });
        return row;
      }));
    }

    function renderRuns() {
      const box = body.querySelector('#autoRuns');
      const runs = state.runs.slice(0, 30);
      if (!runs.length) { box.innerHTML = '<div class="auto-empty">Runs show up here: when, why, how long, and the result.</div>'; return; }
      box.innerHTML = '<table><thead><tr><th>Started</th><th>Job</th><th>Result</th><th>Why</th><th>Took</th><th></th></tr></thead><tbody></tbody></table>';
      const tbody = box.querySelector('tbody');
      for (const r of runs) {
        const tr = document.createElement('tr');
        const took = r.ended && r.started ? Math.max(0, Math.round((r.ended - r.started) / 1000)) : null;
        const why = { manual: 'Run now', late: 'Late (missed while off)', schedule: 'On schedule' }[r.reason] || r.reason || '';
        tr.innerHTML = `<td>${esc(when(r.started))}</td><td class="j"></td><td><span class="pill s-${esc(r.status)}">${esc(r.status)}</span></td><td>${esc(why)}</td>` +
          `<td>${took === null ? '' : took < 60 ? took + 's' : Math.round(took / 60) + 'm'}</td><td>${r.chatId ? '<button type="button" class="linkish">Open</button>' : ''}</td>`;
        tr.querySelector('.j').textContent = r.name || '';
        if (r.note) tr.title = r.note;
        const open = tr.querySelector('button'); if (open) open.onclick = () => { hideDrawer(); openChat(r.chatId); };
        tbody.append(tr);
      }
    }

    async function refresh() {
      try { state = await api('/api/automations'); }
      catch (error) { body.querySelector('#autoState').textContent = 'Automations unavailable: ' + error.message; return; }
      pauseBtn.textContent = state.paused ? 'Resume all' : 'Pause all';
      pauseBtn.setAttribute('aria-pressed', String(state.paused));
      const running = state.jobs.find((j) => j.running);
      body.querySelector('#autoState').textContent = state.paused ? 'All jobs are paused.' : running ? 'Running: ' + running.name : '';
      renderJobs(); renderRuns();
    }
    pauseBtn.onclick = async () => { await api('/api/automations', { method: 'PUT', body: { paused: !state?.paused } }).catch(() => {}); refresh(); };

    function open() {
      closeEditor(); showDrawer(page); refresh();
      clearInterval(timer);
      timer = setInterval(() => { if (!page.classList.contains('open')) return clearInterval(timer); if (form.hidden) refresh(); }, 5000);
    }
    return { open, refresh };
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { when };
  else root.RoundtableAutomations = { mount };
})(typeof window !== 'undefined' ? window : globalThis);
