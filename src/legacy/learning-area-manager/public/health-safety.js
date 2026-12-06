(() => {
  'use strict';
  const tabs = [...document.querySelectorAll('[data-safety-tab]')];
  function selectTab(selected) {
    for (const tab of tabs) {
      const active = tab === selected;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')).hidden = !active;
    }
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', event => {
      const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length,
        Home: 0, End: tabs.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      selectTab(tabs[next]);
      tabs[next].focus();
    });
  });
  const root = document.getElementById('safety-tracking');
  if (!root) return;
  const status = document.getElementById('safety-status');
  const dashboard = document.getElementById('safety-dashboard');
  const list = document.getElementById('safety-records');
  const form = document.getElementById('safety-form');
  const heading = document.getElementById('safety-form-heading');
  const cancel = document.getElementById('safety-cancel');
  const reload = document.getElementById('safety-reload');
  const labels = { procedure: 'Procedure review', equipment: 'Equipment check', training: 'Staff training' };
  let csrf, records = [], today, editing = null, busy = false;
  const node = (tag, text, className) => {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  function reset() {
    editing = null;
    form.reset();
    heading.textContent = 'Add an action';
    cancel.hidden = true;
  }
  function render() {
    const open = records.filter(record => record.status === 'open');
    const overdue = open.filter(record => record.due < today);
    const due = open.filter(record => record.due === today);
    dashboard.replaceChildren(...[
      [String(overdue.length), 'Overdue'], [String(due.length), 'Due today'],
      [String(open.length), 'Open actions']
    ].map(([value, label]) => {
      const card = node('div', '', 'la-safety-metric');
      card.append(node('strong', value), node('span', label));
      return card;
    }));
    dashboard.hidden = false;
    list.replaceChildren();
    if (!records.length) {
      list.append(node('p', 'No tracking actions have been added yet.', 'la-empty'));
      return;
    }
    for (const record of records) {
      const article = node('article', '', 'la-safety-action');
      const details = node('div', '', 'la-safety-action-details');
      const badge = record.status === 'completed' ? 'Completed' : record.due < today ? 'Overdue' : record.due === today ? 'Due today' : 'Open';
      details.append(node('span', labels[record.category], 'la-safety-tag'), node('h3', record.title),
        node('p', 'Owner: ' + record.owner + '  |  Due: ' + record.due),
        node('span', badge, 'la-safety-badge' + (badge === 'Overdue' ? ' is-overdue' : '')));
      if (record.notes) details.append(node('p', record.notes, 'la-safety-action-notes'));
      const edit = node('button', 'Edit', 'la-safety-edit');
      edit.type = 'button';
      edit.setAttribute('aria-label', 'Edit ' + record.title);
      edit.addEventListener('click', () => {
        editing = record;
        for (const name of ['category', 'title', 'owner', 'due', 'status', 'notes']) form.elements[name].value = record[name];
        heading.textContent = 'Edit action';
        cancel.hidden = false;
        form.elements.title.focus();
      });
      article.append(details, edit);
      list.append(article);
    }
  }
  async function responseData(response) {
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error('Team tracking could not verify access or connect. Please retry.');
    }
    return response.json();
  }
  async function load() {
    const response = await fetch(root.dataset.api, { credentials: 'same-origin', cache: 'no-store' });
    const result = await responseData(response);
    if (!response.ok) throw new Error(result.error || 'Team tracking is unavailable.');
    if (!Array.isArray(result.records) || !/^\d{4}-\d{2}-\d{2}$/.test(result.today) || typeof result.csrf !== 'string') {
      throw new Error('Team tracking returned an invalid response.');
    }
    records = result.records;
    today = result.today;
    csrf = result.csrf;
    render();
    form.hidden = false;
  }
  cancel.addEventListener('click', reset);
  reload.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    reload.disabled = true;
    status.textContent = 'Reloading tracking...';
    try { await load(); reset(); status.textContent = 'Tracking reloaded. Date: ' + today + ' (New Zealand).'; }
    catch (error) { status.textContent = error.message + ' Displayed actions may be out of date.'; }
    finally { busy = false; reload.disabled = false; }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    const submit = form.querySelector('button[type="submit"]');
    submit.disabled = true;
    status.textContent = 'Saving action...';
    try {
      const body = Object.fromEntries(['category', 'title', 'owner', 'due', 'status', 'notes'].map(name => [name, form.elements[name].value]));
      if (editing) body.version = editing.version;
      const response = await fetch(root.dataset.api + (editing ? '/' + encodeURIComponent(editing.id) : ''), {
        method: editing ? 'PUT' : 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-health-safety-csrf': csrf }, body: JSON.stringify(body)
      });
      const result = await responseData(response);
      if (!response.ok) throw new Error(result.error || 'The action could not be saved.');
      reset();
      try { await load(); status.textContent = 'Action saved. Date: ' + today + ' (New Zealand).'; }
      catch (error) { status.textContent = 'Action saved, but the list could not be refreshed: ' + error.message; }
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; submit.disabled = false; }
  });
  load().then(() => { status.textContent = 'Tracking loaded. Date: ' + today + ' (New Zealand).'; })
    .catch(error => { status.textContent = error.message; });
})();
