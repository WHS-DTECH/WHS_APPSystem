'use strict';

(() => {
  const calendar = document.getElementById('content-calendar');
  const kind = document.getElementById(calendar.dataset.kindId || 'content-kind');
  const list = document.getElementById(calendar.dataset.listId || 'content-list');
  const heading = document.getElementById('calendar-month');
  const days = document.getElementById('calendar-days');
  const clear = document.getElementById('calendar-clear');
  const overview = document.getElementById('content-overview');
  let month = new Date();
  month = new Date(month.getFullYear(), month.getMonth(), 1);
  let selected = null;
  const iso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

  function filter() {
    for (const article of list.querySelectorAll('article')) {
      article.hidden = Boolean(selected && !(article.dataset.start <= selected && article.dataset.end >= selected));
    }
    clear.hidden = !selected;
  }
  function renderOverview() {
    if (!overview) return;
    overview.replaceChildren();
    if (kind.value !== 'information' && kind.value !== 'activities') return;
    let index = 0;
    for (const article of list.querySelectorAll('article')) {
      const title = article.querySelector('h2, h3');
      if (!title) continue;
      article.id = `international-entry-${++index}`;
      const link = document.createElement('a');
      link.href = `#${article.id}`;
      link.textContent = title.textContent;
      overview.append(link);
    }
  }
  function render() {
    calendar.hidden = kind.value !== 'calendar';
    heading.textContent = month.toLocaleDateString('en-NZ', { month: 'long', year: 'numeric' });
    days.replaceChildren();
    const offset = (month.getDay() + 6) % 7;
    for (let i = 0; i < offset; i++) days.append(document.createElement('span'));
    const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    for (let day = 1; day <= count; day++) {
      const date = iso(new Date(month.getFullYear(), month.getMonth(), day));
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = String(day);
      button.setAttribute('aria-label', date);
      if (date === selected) button.setAttribute('aria-pressed', 'true');
      button.addEventListener('click', () => { selected = date; render(); filter(); });
      days.append(button);
    }
    filter();
    renderOverview();
    document.dispatchEvent(new CustomEvent('international-calendar-change', {
      detail: { year: month.getFullYear(), month: month.getMonth() + 1, selected }
    }));
  }
  document.getElementById('calendar-prev').addEventListener('click', () => {
    month = new Date(month.getFullYear(), month.getMonth() - 1, 1); render();
  });
  document.getElementById('calendar-next').addEventListener('click', () => {
    month = new Date(month.getFullYear(), month.getMonth() + 1, 1); render();
  });
  clear.addEventListener('click', () => { selected = null; render(); });
  kind.addEventListener('change', () => { selected = null; render(); });
  new MutationObserver(() => { filter(); renderOverview(); }).observe(list, { childList: true });
  render();
})();
