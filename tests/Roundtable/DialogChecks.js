const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const publicDir = path.resolve(__dirname, '../../src/Features/Roundtable/App/public');
for (const file of ['index.html', 'automations.js', 'tools-panel.js']) {
  const src = fs.readFileSync(path.join(publicDir, file), 'utf8');
  assert.ok(!/(?<!\.)\b(?:window\.)?(prompt|confirm|alert)\s*\(/.test(src), `${file} must use rtDialog/rt-modal instead of native browser prompt/confirm/alert popups.`);
}

const indexHtml = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
assert.ok(indexHtml.includes('id="newProjModal"'), 'index.html must include the rich #newProjModal UI.');
assert.ok(!indexHtml.includes('<dialog id="rtDialog"'), 'rtDialog should render as a themed .rt-modal panel, not bare <dialog>.');

function makeEl(tag) {
  const classes = new Set();
  const node = {
    tag,
    innerHTML: '',
    hidden: false,
    disabled: false,
    inert: false,
    value: '',
    placeholder: '',
    textContent: '',
    className: '',
    focused: false,
    selected: false,
    children: [],
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    setAttribute() {},
    append(...items) { this.children.push(...items); },
    focus() { this.focused = true; },
    select() { this.selected = true; },
    querySelector(sel) { return els[sel] || makeEl('div'); },
  };
  return node;
}

const els = {
  '.rt-dlg-form': makeEl('form'),
  '.rt-dlg-title': makeEl('span'),
  '.rt-dlg-x': makeEl('button'),
  '.rt-dlg-msg': makeEl('p'),
  '.rt-dlg-detail': makeEl('pre'),
  '.rt-dlg-field': makeEl('label'),
  '.rt-dlg-label': makeEl('span'),
  '.rt-dlg-input': makeEl('input'),
  '.rt-dlg-textarea': makeEl('textarea'),
  '.rt-dlg-cancel': makeEl('button'),
  '.rt-dlg-ok': makeEl('button'),
};
const created = [];
const sandbox = {
  window: {},
  document: {
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
    body: { append(el) { created.push(el); } },
    createElement(tag) {
      const el = makeEl(tag);
      el.querySelector = (sel) => els[sel];
      return el;
    },
  },
};
vm.runInNewContext(fs.readFileSync(path.join(publicDir, 'ui-dialog.js'), 'utf8'), sandbox);

(async () => {
  const { rtDialog } = sandbox.window;
  assert.ok(rtDialog && typeof rtDialog.prompt === 'function' && typeof rtDialog.confirm === 'function' && typeof rtDialog.alert === 'function');

  // Empty trimmed prompt disables OK; submitting non-empty text returns trimmed string.
  const p = rtDialog.prompt({ title: 'Commit AI changes', label: 'Message', confirmText: 'Commit', multiline: true });
  await Promise.resolve();
  assert.equal(created[0].classList.contains('open'), true);
  assert.equal(els['.rt-dlg-input'].hidden, true);
  assert.equal(els['.rt-dlg-textarea'].hidden, false);
  assert.equal(els['.rt-dlg-ok'].disabled, true);
  els['.rt-dlg-textarea'].value = '  Fix scheduler guard  ';
  els['.rt-dlg-textarea'].oninput();
  assert.equal(els['.rt-dlg-ok'].disabled, false);
  els['.rt-dlg-form'].onsubmit({ preventDefault() {} });
  assert.equal(await p, 'Fix scheduler guard');
  assert.equal(created[0].classList.contains('open'), false);

  // Close (✕) or Cancel resolves false for confirm.
  const c = rtDialog.confirm({ title: 'Delete', message: 'Sure?', danger: true });
  await Promise.resolve();
  assert.match(els['.rt-dlg-ok'].className, /\bdanger\b/);
  els['.rt-dlg-x'].onclick();
  assert.equal(await c, false);

  const c2 = rtDialog.confirm({ title: 'Delete', message: 'Sure?' });
  await Promise.resolve();
  els['.rt-dlg-form'].onsubmit({ preventDefault() {} });
  assert.equal(await c2, true);

  console.log('Passed themed .rt-modal UI & #newProjModal checks (zero native browser popups).');
})();
