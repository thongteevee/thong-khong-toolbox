// In-app Roundtable modal helpers (.rt-modal / .rt-box) matching Build & Automations UI.
// Replaces native browser prompt()/confirm()/alert() and bare <dialog> text boxes.
(function initRoundtableDialogs() {
  let modalEl = null;
  let queue = Promise.resolve();

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement('div');
    modalEl.id = 'rtDialog';
    modalEl.className = 'rt-modal rt-prompt-modal';
    modalEl.setAttribute('role', 'dialog');
    modalEl.setAttribute('aria-modal', 'true');
    modalEl.inert = true;
    modalEl.innerHTML =
      '<div class="rt-box">' +
        '<header><span class="rt-dlg-title"></span><div class="spacer"></div>' +
          '<button type="button" class="icon-btn rt-dlg-x" aria-label="Close"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 6l12 12M18 6L6 18"/></svg></button>' +
        '</header>' +
        '<form class="rt-body rt-dlg-form" novalidate>' +
          '<p class="rt-dlg-msg"></p>' +
          '<pre class="rt-dlg-detail" hidden></pre>' +
          '<label class="rt-dlg-field" hidden>' +
            '<span class="rt-dlg-label"></span>' +
            '<input class="rt-dlg-input" type="text" autocomplete="off">' +
            '<textarea class="rt-dlg-textarea" rows="3" hidden></textarea>' +
          '</label>' +
          '<div class="rt-dlg-acts">' +
            '<button type="button" class="btn rt-dlg-cancel">Cancel</button>' +
            '<button type="submit" class="btn primary rt-dlg-ok">OK</button>' +
          '</div>' +
        '</form>' +
      '</div>';
    document.body.append(modalEl);
    return modalEl;
  }

  function openModal(setup) {
    const run = () => new Promise((resolve) => {
      const modal = ensureModal();
      const form = modal.querySelector('.rt-dlg-form');
      const titleEl = modal.querySelector('.rt-dlg-title');
      const closeBtn = modal.querySelector('.rt-dlg-x');
      const msgEl = modal.querySelector('.rt-dlg-msg');
      const detailEl = modal.querySelector('.rt-dlg-detail');
      const fieldEl = modal.querySelector('.rt-dlg-field');
      const labelEl = modal.querySelector('.rt-dlg-label');
      const inputEl = modal.querySelector('.rt-dlg-input');
      const textareaEl = modal.querySelector('.rt-dlg-textarea');
      const cancelBtn = modal.querySelector('.rt-dlg-cancel');
      const okBtn = modal.querySelector('.rt-dlg-ok');

      const prevFocus = document.activeElement;
      let done = false;
      const finish = (value) => {
        if (done) return;
        done = true;
        form.onsubmit = null;
        cancelBtn.onclick = null;
        closeBtn.onclick = null;
        modal.onclick = null;
        inputEl.oninput = null;
        textareaEl.oninput = null;
        document.removeEventListener('keydown', onKey, true);
        modal.classList.remove('open');
        modal.inert = true;
        if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
        resolve(value);
      };

      const cfg = setup({ titleEl, msgEl, detailEl, fieldEl, labelEl, inputEl, textareaEl, cancelBtn, okBtn, finish });
      const onKey = (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(cfg.cancelValue); }
      };
      document.addEventListener('keydown', onKey, true);
      modal.onclick = (e) => { if (e.target === modal) finish(cfg.cancelValue); };
      cancelBtn.onclick = () => finish(cfg.cancelValue);
      closeBtn.onclick = () => finish(cfg.cancelValue);
      form.onsubmit = (e) => { e.preventDefault(); cfg.onSubmit(); };

      modal.inert = false;
      modal.classList.add('open');
      const activeControl = cfg.activeControl;
      if (activeControl) {
        activeControl.focus();
        if (activeControl.value && typeof activeControl.select === 'function') activeControl.select();
      } else {
        okBtn.focus();
      }
    });
    const next = queue.then(run, run);
    queue = next.catch(() => {});
    return next;
  }

  function prompt(opts) {
    const o = typeof opts === 'string' ? { title: opts } : (opts || {});
    return openModal(({ titleEl, msgEl, detailEl, fieldEl, labelEl, inputEl, textareaEl, cancelBtn, okBtn, finish }) => {
      titleEl.textContent = o.title || 'Input';
      msgEl.hidden = !o.message;
      msgEl.textContent = o.message || '';
      detailEl.hidden = true;
      fieldEl.hidden = false;
      labelEl.hidden = !o.label;
      labelEl.textContent = o.label || '';

      const multiline = Boolean(o.multiline);
      inputEl.hidden = multiline;
      textareaEl.hidden = !multiline;
      const ctrl = multiline ? textareaEl : inputEl;
      ctrl.value = o.value || '';
      ctrl.placeholder = o.placeholder || '';
      cancelBtn.hidden = false;
      cancelBtn.textContent = o.cancelText || 'Cancel';
      okBtn.className = 'btn primary rt-dlg-ok';
      okBtn.textContent = o.confirmText || 'Save';

      const syncOk = () => {
        okBtn.disabled = !o.allowEmpty && !ctrl.value.trim();
      };
      ctrl.oninput = syncOk;
      syncOk();

      return {
        cancelValue: null,
        activeControl: ctrl,
        onSubmit: () => {
          const val = ctrl.value.trim();
          if (!o.allowEmpty && !val) { ctrl.focus(); return; }
          finish(o.allowEmpty ? ctrl.value : val);
        },
      };
    });
  }

  function confirm(opts) {
    const o = typeof opts === 'string' ? { message: opts } : (opts || {});
    return openModal(({ titleEl, msgEl, detailEl, fieldEl, inputEl, textareaEl, cancelBtn, okBtn, finish }) => {
      titleEl.textContent = o.title || 'Confirm';
      msgEl.hidden = !o.message;
      msgEl.textContent = o.message || '';
      detailEl.hidden = !o.detail;
      detailEl.textContent = o.detail || '';
      fieldEl.hidden = true;
      inputEl.hidden = true;
      textareaEl.hidden = true;
      cancelBtn.hidden = false;
      cancelBtn.textContent = o.cancelText || 'Cancel';
      okBtn.className = 'btn rt-dlg-ok ' + (o.danger ? 'danger' : 'primary');
      okBtn.disabled = false;
      okBtn.textContent = o.confirmText || 'Confirm';
      return {
        cancelValue: false,
        onSubmit: () => finish(true),
      };
    });
  }

  function alert(opts) {
    const o = typeof opts === 'string' ? { message: opts } : (opts || {});
    return openModal(({ titleEl, msgEl, detailEl, fieldEl, inputEl, textareaEl, cancelBtn, okBtn, finish }) => {
      titleEl.textContent = o.title || 'Notice';
      msgEl.hidden = !o.message;
      msgEl.textContent = o.message || '';
      detailEl.hidden = true;
      fieldEl.hidden = true;
      inputEl.hidden = true;
      textareaEl.hidden = true;
      cancelBtn.hidden = true;
      okBtn.className = 'btn primary rt-dlg-ok';
      okBtn.disabled = false;
      okBtn.textContent = o.okText || 'OK';
      return {
        cancelValue: undefined,
        onSubmit: () => finish(undefined),
      };
    });
  }

  window.rtDialog = { prompt, confirm, alert };
})();
