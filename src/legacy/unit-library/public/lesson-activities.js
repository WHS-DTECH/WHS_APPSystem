(() => {
  'use strict';
  const search = document.getElementById('lesson-index-search');
  const status = document.getElementById('lesson-index-status');
  const container = document.getElementById('lesson-index-rows');
  const count = document.getElementById('lesson-index-count');
  const sortField = document.getElementById('lesson-sort-field');
  const sortOrder = document.getElementById('lesson-sort-order');
  const clear = document.getElementById('lesson-index-clear');
  const columns = [['id', 'Activity ID'], ['name', 'Activity name'], ['years', 'Year levels'],
    ['topics', 'Unit Topics'], ['type', 'Activity type'], ['delivery', 'Delivery method'],
    ['priority', 'Priority'], ['status', 'Status'], ['context', 'Theme / context']];
  const filters = ['years', 'topics', 'type', 'delivery', 'priority', 'status']
    .map(key => ({ key, select: document.getElementById('lesson-filter-' + key) }));
  const collator = new Intl.Collator('en-NZ', { numeric: true, sensitivity: 'base' });
  let activities = [], synced = false;

  function filterValues(activity, key) {
    return (key === 'topics' ? activity[key].split(';') : [activity[key]])
      .map(value => value.trim()).filter(Boolean);
  }
  function populateFilters() {
    filters.forEach(({ key, select }) => {
      const values = [...new Set(activities.flatMap(activity => filterValues(activity, key)))];
      values.sort(collator.compare);
      values.forEach(value => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = value;
        select.append(option);
      });
    });
  }
  function render() {
    const query = search.value.trim().toLocaleLowerCase();
    const matching = activities.filter(activity =>
      columns.some(([key]) => activity[key].toLocaleLowerCase().includes(query)) &&
      filters.every(({ key, select }) => !select.value || filterValues(activity, key).includes(select.value)));
    if (sortField.value) {
      const key = sortField.value, direction = sortOrder.value === 'desc' ? -1 : 1;
      matching.sort((a, b) => {
        if (!a[key] || !b[key]) return a[key] ? -1 : b[key] ? 1 : 0;
        return direction * collator.compare(a[key], b[key]);
      });
    }
    count.textContent = synced ? `Showing ${matching.length} of ${activities.length} activities.` : '';
    container.replaceChildren();
    if (!matching.length) {
      const message = document.createElement('p');
      message.textContent = activities.length ? 'No activities match the search and filters.' :
        synced ? 'No activities are listed in the Activity Index.' : 'No activities have been synced.';
      container.append(message);
      return;
    }
    const table = document.createElement('table');
    const head = document.createElement('thead'), heading = document.createElement('tr');
    columns.forEach(([, title]) => {
      const th = document.createElement('th');
      th.scope = 'col';
      th.textContent = title;
      heading.append(th);
    });
    head.append(heading);
    const body = document.createElement('tbody');
    matching.forEach(activity => {
      const row = document.createElement('tr');
      columns.forEach(([key]) => {
        const cell = document.createElement('td');
        cell.textContent = activity[key];
        row.append(cell);
      });
      body.append(row);
    });
    table.append(head, body);
    container.append(table);
  }
  search.addEventListener('input', render);
  filters.forEach(({ select }) => select.addEventListener('change', render));
  sortField.addEventListener('change', () => {
    sortOrder.disabled = !sortField.value;
    render();
  });
  sortOrder.addEventListener('change', render);
  clear.addEventListener('click', () => {
    search.value = '';
    filters.forEach(({ select }) => { select.value = ''; });
    sortField.value = '';
    sortOrder.value = 'asc';
    sortOrder.disabled = true;
    render();
  });
  fetch(document.body.dataset.libraryApi + 'lesson-activities').then(async response => {
    if (!response.ok) throw new Error('Lesson activities could not be loaded. Please retry.');
    const data = await response.json();
    activities = data.activities || [];
    synced = Boolean(data.syncedAt);
    populateFilters();
    status.textContent = data.lastError || (data.syncedAt ?
      'Last synced: ' + new Date(data.syncedAt).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland' }) :
      'Lesson activities have not yet synced. Ask a Global administrator to check automatic spreadsheet sync.');
    status.setAttribute('role', data.lastError ? 'alert' : 'status');
    render();
  }).catch(error => {
    status.textContent = error.message;
    status.setAttribute('role', 'alert');
  });
})();
