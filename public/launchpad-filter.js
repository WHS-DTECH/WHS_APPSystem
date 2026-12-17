(function () {
  const panel = document.getElementById('app-search-panel');
  const input = document.getElementById('app-search');
  const status = document.getElementById('app-search-status');
  const empty = document.getElementById('app-search-empty');
  const groups = Array.from(document.querySelectorAll('[data-app-group]'));
  if (!panel || !input || !status || !empty || !groups.length) return;

  const normalize = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
  const cards = groups.map(group => ({
    group,
    jump: document.querySelector(`[data-group-link="${group.dataset.group}"]`),
    count: group.querySelector('.group-count'),
    items: Array.from(group.querySelectorAll('[data-app-card]')).map(element => ({
      element,
      text: normalize(element.querySelector('h4').textContent + ' ' + element.querySelector('.description').textContent)
    }))
  }));
  function filter() {
    const query = normalize(input.value.trim());
    let total = 0;
    for (const section of cards) {
      let count = 0;
      for (const item of section.items) {
        const matches = item.text.includes(query);
        item.element.hidden = !matches;
        if (matches) count++;
      }
      total += count;
      section.group.hidden = count === 0;
      if (section.jump) section.jump.hidden = count === 0;
      section.count.textContent = `${count} ${count === 1 ? 'app' : 'apps'}`;
    }
    empty.hidden = total !== 0;
    status.textContent = `${total} ${total === 1 ? 'app' : 'apps'} shown`;
  }
  input.addEventListener('input', filter);
  panel.hidden = false;
  filter();
}());
