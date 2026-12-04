function mountComposerMenu(input, menu, getItems, available) {
  let options = [], active = -1, start = 0, end = 0;
  function close() {
    menu.hidden = true;
    input.removeAttribute('aria-activedescendant');
  }
  function highlight(index) {
    active = index;
    Array.from(menu.children).forEach((button, i) => button.setAttribute('aria-selected', String(active === i)));
    if (index < 0) return input.removeAttribute('aria-activedescendant');
    const selected = menu.children[index];
    input.setAttribute('aria-activedescendant', selected.id);
    selected.scrollIntoView({ block: 'nearest' });
  }
  function choose(i) {
    const option = options[i];
    if (!option || option.disabled) return;
    input.setRangeText(option.value || '', start, end, 'end');
    input.focus();
    input.dispatchEvent(new Event('input', { bubbles: true }));
    close();
    option.action?.();
  }
  function update() {
    const caret = input.selectionStart;
    const match = input.value.slice(0, caret).match(/(?:^|\s)@([\w-]*)$/);
    if (!available() || !match || input.selectionEnd !== caret) return close();
    start = caret - match[1].length - 1;
    end = caret + (input.value.slice(caret).match(/^[\w-]*/)[0].length);
    const query = match[1].toLowerCase();
    options = getItems().filter(o => o.label.toLowerCase().includes(query));
    if (!options.length) return close();
    menu.replaceChildren();
    for (const [i, option] of options.entries()) {
      const button = document.createElement('button');
      button.type = 'button'; button.tabIndex = -1; button.disabled = !!option.disabled;
      button.id = 'composer-option-' + i; button.setAttribute('role', 'option');
      const title = document.createElement('b'); title.textContent = option.label;
      const hint = document.createElement('small'); hint.textContent = option.description;
      button.append(title, hint);
      button.onmousedown = e => e.preventDefault();
      button.onclick = () => choose(i);
      menu.append(button);
    }
    menu.hidden = false;
    highlight(options.findIndex(o => !o.disabled));
  }
  input.addEventListener('input', update);
  input.addEventListener('click', update);
  input.addEventListener('keyup', e => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) update(); });
  input.addEventListener('keydown', e => {
    if (menu.hidden || e.isComposing || e.shiftKey) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (active < 0) return;
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(active); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const step = e.key === 'ArrowDown' ? 1 : -1;
    let index = active;
    do { index = (index + options.length + step) % options.length; } while (options[index].disabled);
    highlight(index);
  });
  document.addEventListener('pointerdown', e => { if (e.target !== input && !menu.contains(e.target)) close(); });
  input.addEventListener('blur', close);
  return { close };
}
