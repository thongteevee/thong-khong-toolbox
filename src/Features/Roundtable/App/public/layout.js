(function (root) {
  function organize() {
    const body = document.querySelector('#drawer > .body');
    if (body.querySelector('.settings-section')) return;
    const sections = new Map([...body.children].map((section) => [section.querySelector('h4')?.textContent.trim(), section]));
    const groups = [
      ['Models', ['AIs'], true], ['Conversation', ['Mode', 'Seats at the table', 'Conversation flow']],
      ['Moderator', ['Moderator']], ['Memory', ['Memory in this chat']], ['New chats', ['New chats']],
    ];
    for (const [label, names, open] of groups) {
      const details = document.createElement('details'); details.className = 'settings-section'; details.open = !!open;
      const summary = document.createElement('summary'); summary.textContent = label;
      const content = document.createElement('div'); content.className = 'setting-content';
      const found = names.filter((name) => sections.has(name));
      if (!found.length) continue; // never show an empty group
      for (const name of found) content.append(sections.get(name));
      details.append(summary, content); body.append(details);
    }
  }
  root.RoundtableLayout = { organize };
})(window);
