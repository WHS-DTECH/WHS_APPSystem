(function () {
  const panel = document.getElementById('app-search-panel');
  const input = document.getElementById('app-search');
  const status = document.getElementById('app-search-status');
  const empty = document.getElementById('app-search-empty');
  const groups = Array.from(document.querySelectorAll('[data-app-group]'));
  const all = document.querySelector('[data-group-all]');
  if (!panel || !input || !status || !empty || !all || !groups.length) return;

  const normalize = value => value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase();
  let selected = '';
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
      const active = selected === section.group.dataset.group;
      const shown = !selected || active;
      if (shown) total += count;
      section.group.hidden = !shown || count === 0;
      if (section.jump) {
        section.jump.hidden = count === 0 && !active;
        section.jump.setAttribute('aria-pressed', String(active));
      }
      section.count.textContent = `${count} ${count === 1 ? 'app' : 'apps'}`;
    }
    all.setAttribute('aria-pressed', String(!selected));
    empty.hidden = total !== 0;
    status.textContent = `${total} ${total === 1 ? 'app' : 'apps'} shown`;
  }
  for (const section of cards) {
    if (!section.jump) continue;
    section.jump.setAttribute('role', 'button');
    section.jump.addEventListener('click', event => {
      event.preventDefault();
      const category = section.group.dataset.group;
      selected = selected === category ? '' : category;
      filter();
    });
    section.jump.addEventListener('keydown', event => {
      if (event.key === ' ') {
        event.preventDefault();
        section.jump.click();
      }
    });
  }
  all.addEventListener('click', () => { selected = ''; filter(); });
  input.addEventListener('input', filter);
  panel.hidden = false;
  all.hidden = false;
  filter();
}());
