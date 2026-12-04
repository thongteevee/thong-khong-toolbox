(function (root) {
  function choices(catalog, saved) {
    const items = [...catalog];
    if (saved && !items.some((item) => item.id === saved)) items.push({ id: saved, label: saved + ' (saved/custom ID)', efforts: ['default'] });
    return items;
  }
  async function mount({ host, catalog, savedModel, savedEffort, onChange }) {
    const models = choices(await catalog, savedModel);
    if (!host.isConnected) return;
    host.replaceChildren();
    const modelLabel = document.createElement('label'); modelLabel.textContent = 'Model';
    const select = document.createElement('select'); select.setAttribute('aria-label', 'Model');
    for (const model of models) { const option = document.createElement('option'); option.value = model.id; option.textContent = model.id === 'default' ? 'Auto' : model.label; select.append(option); }
    const customOption = document.createElement('option'); customOption.value = '__custom__'; customOption.textContent = 'Custom model ID…'; select.append(customOption);
    select.value = savedModel || 'default'; modelLabel.append(select);
    const custom = document.createElement('input'); custom.placeholder = 'Enter exact model ID'; custom.setAttribute('aria-label', 'Custom model ID'); custom.style.display = 'none';
    modelLabel.append(custom);
    const effortLabel = document.createElement('label'); effortLabel.textContent = 'Reasoning effort';
    const effort = document.createElement('select'); effort.setAttribute('aria-label', 'Reasoning effort'); effortLabel.append(effort);
    function fillEffort() {
      effort.replaceChildren();
      const available = models.find((model) => model.id === select.value)?.efforts || ['default'];
      for (const value of available) { const option = document.createElement('option'); option.value = value; option.textContent = value === 'default' ? 'Auto' : value; effort.append(option); }
      effort.value = available.includes(savedEffort) ? savedEffort : 'default';
    }
    fillEffort(); host.append(modelLabel, effortLabel);
    select.onchange = () => {
      custom.style.display = select.value === '__custom__' ? '' : 'none';
      if (select.value === '__custom__') { custom.focus(); return; }
      onChange({ model: select.value, effort: 'default' });
    };
    custom.onchange = () => { if (custom.value.trim()) onChange({ model: custom.value.trim(), effort: 'default' }); };
    effort.onchange = () => onChange({ effort: effort.value });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { choices };
  else root.RoundtableModels = { mount };
})(typeof window !== 'undefined' ? window : globalThis);
