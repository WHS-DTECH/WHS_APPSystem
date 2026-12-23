((root) => {
  'use strict';
  const responsibilityNames = ['HOLA', 'TIMETABLE', 'DTECH', 'CURRICULUM DEVELOPMENT', 'APP BUILD', 'WHĀNAU', 'PPTA', 'MODERATION', 'ADMINISTRATION', 'MISCELLANEOUS'];
  const staff = ['RR', 'RS', 'DK', 'NJ', 'EP', 'MR', 'VP'];
  const labelKey = name => String(name || '').normalize('NFKC').trim().replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').toLocaleUpperCase('en-NZ');
  const allFilter = '@all', unclassifiedFilter = '@unclassified', departmentFilter = '@department', pgcFilter = '@pgc', minedFilter = '@mined';
  const projectMappings = new Map([
    ['TH - WHS BOARD GAME', ['curriculum', 'TH – WHS Board Game']],
    ['TH - SPACE/ASTRONOMY', ['curriculum', 'TH – Space/Astronomy']],
    ['UNIT PLANNING', ['curriculum', 'Unit Planning']],
    ['LICENCE KITS', ['curriculum', 'Licence Kits']],
    ['LEARNING RESOURCES', ['curriculum', 'Learning Resources']],
    ['WHSAPPS', ['appbuilding', 'WHS_APPSystem']],
    ['WHS_APPSYSTEM', ['appbuilding', 'WHS_APPSystem']],
    ['DTECH - HUB', ['appbuilding', 'DTECH-HUB']],
    ['FOOD - HUB', ['appbuilding', 'Food-HUB']]
  ]);

  function projectFor(card) {
    if (!card || ['pgc', 'meetings', 'mined'].includes(card.role)) return null;
    const lookup = value => projectMappings.get(labelKey(value).replace(/\s*-\s*/g, ' - '));
    const description = card.description || '';
    const source = /^Source:\s*Google Tasks\s*\/\s*(.+?)\s*$/im.exec(description);
    const explicit = /^Project:\s*(.+?)\s*$/im.exec(description);
    const curriculum = card.role === 'curriculum' || card.originResponsibility === 'CURRICULUM DEVELOPMENT';
    const appBuilding = !curriculum && (card.role === 'appbuild' || labelKey(card.listName) === 'DONE - APP BUILD' ||
      card.originResponsibility === 'APP BUILD' || /^\s*responsibility:\s*APP BUILD\s*$/im.test(description) ||
      (card.labels || []).some(label => labelKey(label.name) === 'APP BUILD'));
    const permitted = match => match && (!appBuilding || match[0] === 'appbuilding') &&
      (!curriculum || match[0] === 'curriculum');
    for (const candidate of [source?.[1], explicit?.[1]]) {
      const match = candidate && lookup(candidate);
      if (permitted(match)) return { category: match[0], name: match[1] };
    }
    const labels = new Map((card.labels || []).map(label => lookup(label.name))
      .filter(permitted)
      .map(match => [match[0] + ':' + match[1], match]));
    if (labels.size === 1) {
      const match = labels.values().next().value;
      return { category: match[0], name: match[1] };
    }
    if (labels.size > 1) return curriculum ? { category: 'curriculum', name: 'Other curriculum tasks' } :
      appBuilding ? { category: 'appbuilding', name: 'Other app-building tasks' } : null;
    const appTitle = /^(WHS_APPSystem|DTECH-HUB|Food-HUB)\s*(?::|[–—]|\s-\s)/i.exec(card.title || '');
    if (appTitle && !curriculum) {
      const match = lookup(appTitle[1]);
      return { category: match[0], name: match[1] };
    }
    if (!appBuilding && /^Licence Kit:/i.test(card.title || '')) return { category: 'curriculum', name: 'Licence Kits' };
    if (!appBuilding && (/^WHS Board Game\s*\|\s*LP\d+\s*[-–—]/i.test(description) ||
        /^DTECH\s*[-–—]\s*WHS Board Game resource:/i.test(card.title || ''))) {
      return { category: 'curriculum', name: 'TH – WHS Board Game' };
    }
    if (curriculum) return { category: 'curriculum', name: 'Other curriculum tasks' };
    if (appBuilding) {
      return { category: 'appbuilding', name: 'Other app-building tasks' };
    }
    return null;
  }

  function responsibilities(card) {
    if (!card) return new Set();
    if (card.role === 'mined') return new Set(['HOLA', minedFilter]);
    if (card.role === 'pgc') {
      const match = /^PGC - (RR|RS|DK|NJ|EP|MR|VP)$/.exec(labelKey(card.listName));
      return new Set(match ? ['HOLA', pgcFilter, 'PGC - ' + match[1]] : ['HOLA', pgcFilter]);
    }
    const keys = new Set((card.labels || []).map(label => labelKey(label.name))
      .filter(key => responsibilityNames.includes(key)));
    if (card.role === 'meetings') {
      const primary = root.plannerTodoTrello.meetingMetadata(card).responsibility;
      if (responsibilityNames.includes(labelKey(primary))) keys.add(labelKey(primary));
    }
    if (card.role === 'filed') {
      const match = /^DONE - (.+)$/.exec(labelKey(card.listName));
      if (match && responsibilityNames.includes(match[1])) keys.add(match[1]);
    }
    const project = projectFor(card);
    if (project?.category === 'curriculum') {
      keys.add('CURRICULUM DEVELOPMENT');
      if (card.role === 'curriculum' || card.originResponsibility === 'CURRICULUM DEVELOPMENT') keys.delete('APP BUILD');
    }
    if (project?.category === 'appbuilding') {
      keys.add('APP BUILD');
      keys.delete('DTECH');
    }
    if (keys.has('HOLA')) keys.add(departmentFilter);
    return keys;
  }

  function matchesResponsibility(card, selected) {
    if (selected === allFilter) return true;
    const keys = responsibilities(card);
    return selected === unclassifiedFilter ? keys.size === 0 : keys.has(selected);
  }

  function matchesCompletionDate(card, from, to) {
    if (!from && !to) return true;
    if (from && to && from > to) return false;
    if (card.completionActivity !== 'verified' || !card.completedAt || !Number.isFinite(Date.parse(card.completedAt))) return false;
    const day = root.plannerTodoTrello.dateKey(card.completedAt);
    return (!from || day >= from) && (!to || day <= to);
  }

  function model(data, today) {
    const { groups } = root.plannerTodoTrello.groupCards(data.lists, today);
    const active = [...['urgent', 'today', 'upcoming', 'todo', 'doing', 'waiting'].flatMap(key => groups[key]),
      ...groups.doneOther.filter(card => !card.dueComplete)];
    const end = new Date(today + 'T00:00:00Z');
    end.setUTCDate(end.getUTCDate() + (7 - end.getUTCDay()) % 7);
    const weekEnd = end.toISOString().slice(0, 10);
    const meetings = root.plannerTodoTrello.meetingViews(groups, today);
    const attention = card => card.role === 'urgent' || !!(card.dueDate && card.dueDate < today);
    const summary = {
      attention: active.filter(attention).length,
      today: active.filter(card => card.dueDate === today).length + meetings.today.length,
      week: active.filter(card => card.dueDate > today && card.dueDate <= weekEnd).length +
        meetings.all.filter(event => event.date > today && event.date <= weekEnd).length,
      outstanding: active.length
    };
    const labels = new Map(responsibilityNames.map(name => [name, { name, color: null, count: 0 }]));
    for (const list of data.lists) for (const card of list.cards) for (const label of card.labels || []) {
      const key = labelKey(label.name);
      if (labels.has(key) && !labels.get(key).color && label.color) labels.get(key).color = label.color;
    }
    for (const card of active) for (const key of responsibilities(card)) {
      if (labels.has(key)) labels.get(key).count++;
    }
    return { groups, active, summary, labels: [...labels.values()], meetings, weekEnd, attention,
      unclassified: active.filter(card => responsibilities(card).size === 0).length };
  }

  function mount(host, { api, getCsrf }) {
    const shared = root.plannerTodoTrello;
    shared.configureCompletion(api, getCsrf);
    const { make, cardNode, dateKey } = shared;
    host.className = 'todo-dashboard';
    host.setAttribute('data-planner-navigation', '');
    const heading = make('h2', 'Trello ToDo Dashboard');
    const toolbar = make('div', '', { class: 'todo-dashboard-toolbar' });
    const refresh = make('button', 'Refresh', { type: 'button' });
    const board = make('a', 'Open Trello board', { href: 'https://trello.com/b/QsFC8J3m/school-email-todo',
      target: '_blank', rel: 'noopener noreferrer' });
    const status = make('p', 'Connecting to Trello…', { role: 'status', 'aria-live': 'polite', class: 'todo-status' });
    toolbar.append(refresh, board); host.append(heading, toolbar, status);
    const body = make('div', '', { class: 'todo-dashboard-body' });
    host.append(body);
    let selected = allFilter, summaryFilter = '', search = '', sort = 'priority', currentData, disposed = false;
    let completedFrom = '', completedTo = '', selectedItem = null;
    const expandedFiled = new Set(), expandedFolders = new Set(), expandedProjects = new Set();
    const expandedGroups = new Set(['attention', 'today', 'curriculum', 'appbuilding']);

    function render(data, current) {
      currentData = data;
      const today = dateKey(Date.now()), result = model(data || { lists: [] }, today);
      const hasMeetings = !!data?.lists.some(list => list.role === 'meetings');
      const missingLists = data ? ['APP BUILD', 'CURRICULUM DEVELOPMENT', ...staff.map(name => 'PGC - ' + name)]
        .filter(name => !data.lists.some(list => labelKey(list.name) === name)) : [];
      const allCards = (data?.lists || []).flatMap(list => list.cards.map(card => ({
        ...card, dueDate: card.due ? dateKey(card.due) : '', role: list.role, listId: list.id, listName: list.name
      })));
      const selectedCard = selectedItem?.kind === 'card' ? allCards.find(card => card.id === selectedItem.id) : null;
      const selectedMeeting = selectedItem?.kind === 'meeting' ? result.meetings.all.find(event => event.id === selectedItem.id) : null;
      if (selectedItem && !selectedCard && !selectedMeeting) selectedItem = null;
      body.replaceChildren();
      const summary = make('div', '', { class: 'todo-dashboard-summary', 'aria-label': 'Task summary' });
      for (const [key, title, subtitle] of [['attention', 'Needs attention', 'Urgent & overdue'],
        ['today', 'Today', "Today's commitments"], ['week', 'This week', 'Upcoming commitments'],
        ['outstanding', 'Outstanding', 'All unfinished tasks']]) {
        const partial = data && (missingLists.length || !hasMeetings && (key === 'today' || key === 'week'));
        const button = make('button', '', { type: 'button', 'aria-pressed': String(summaryFilter === key),
          class: 'todo-summary-button' + (key === 'attention' && data && result.summary.attention ? ' todo-summary-attention' : '') });
        button.append(make('strong', data ? String(result.summary[key]) + (partial ? '+?' : '') : '?'),
          make('span', title), make('small', subtitle));
        button.addEventListener('click', () => {
          summaryFilter = summaryFilter === key ? '' : key;
          expandedGroups.clear();
          if (!summaryFilter) ['attention', 'today', 'curriculum', 'appbuilding'].forEach(value => expandedGroups.add(value));
          else if (summaryFilter === 'outstanding') ['attention', 'today', 'week', 'other', 'curriculum', 'appbuilding', 'waiting'].forEach(value => expandedGroups.add(value));
          else expandedGroups.add(summaryFilter);
          render(currentData, current);
          host.querySelector('.todo-dashboard-summary button[aria-pressed="true"]')?.focus();
        });
        summary.append(button);
      }
      body.append(summary);
      const columns = make('div', '', { class: 'todo-dashboard-columns' });
      const left = make('section', '', { class: 'todo-dashboard-column', 'aria-label': 'Responsibilities' });
      const middle = make('section', '', { class: 'todo-dashboard-column', 'aria-label': 'Active tasks' });
      const right = make('section', '', { class: 'todo-dashboard-column', 'aria-label': 'Progress and details' });
      columns.append(left, middle, right); body.append(columns);
      left.append(make('h3', 'Responsibilities'));
      const filters = make('div', '', { class: 'todo-dashboard-filters term-trello-cards' });
      const labelInfo = key => result.labels.find(label => label.name === key);
      const count = key => result.active.filter(card => matchesResponsibility(card, key)).length;
      const filterButton = (parent, key, name, color) => {
        const incomplete = missingLists.length && (key === allFilter || key === 'HOLA' || key === pgcFilter ||
          key === 'APP BUILD' && missingLists.includes('APP BUILD') || missingLists.includes(key));
        const button = make('button', name + ' (' + (data ? count(key) + (incomplete ? '+?' : '') : '?') + ')', {
          type: 'button', 'aria-pressed': String(selected === key)
        });
        if (color) button.setAttribute('data-trello-colour', color);
        button.addEventListener('click', event => {
          event.stopPropagation();
          selected = key; selectedItem = null;
          expandedGroups.clear();
          if (selected === allFilter && !summaryFilter) {
            ['attention', 'today', 'curriculum', 'appbuilding'].forEach(value => expandedGroups.add(value));
          } else {
            for (const card of result.active) if (cardVisible(card) && matches(card)) expandedGroups.add(cardCategory(card));
            for (const meeting of result.meetings.all) if (eventVisible(meeting) && meetingMatches(meeting)) {
              expandedGroups.add(eventCategory(meeting));
            }
          }
          render(currentData, current);
          host.querySelector('.todo-dashboard-filters button[aria-pressed="true"]')?.focus();
        });
        parent.append(button);
      };
      const folder = (parent, key, label, filter, color) => {
        const box = make('details', '', { class: 'todo-responsibility-folder' });
        box.open = expandedFolders.has(key);
        box.addEventListener('toggle', () => {
          if (!box.isConnected) return;
          if (box.open) expandedFolders.add(key); else expandedFolders.delete(key);
        });
        const row = make('summary', '', { class: 'todo-responsibility-row' });
        filterButton(row, filter, label, color);
        box.append(row); parent.append(box);
        return box;
      };
      filterButton(filters, allFilter, 'All');
      const hola = folder(filters, 'hola', 'HOLA', 'HOLA', labelInfo('HOLA')?.color);
      filterButton(hola, departmentFilter, 'Department tasks', labelInfo('HOLA')?.color);
      const pgc = folder(hola, 'pgc', 'PGC', pgcFilter, labelInfo('HOLA')?.color);
      for (const person of staff) filterButton(pgc, 'PGC - ' + person, person, labelInfo('HOLA')?.color);
      const mined = folder(hola, 'mined', 'MINED – Curriculum Updates', minedFilter, labelInfo('HOLA')?.color);
      const references = (data?.lists || []).find(list => list.role === 'mined');
      if (!references) mined.append(make('p', data ? 'MINED reference list unavailable.' : 'Trello data unavailable.'));
      else {
        const list = make('ul', '', { class: 'todo-cards' });
        for (const card of references.cards) {
          const item = make('li', '', { class: 'todo-card' });
          const entry = { ...card, role: 'mined', listName: references.name, listId: references.id,
            dueDate: card.due ? dateKey(card.due) : '' };
          const view = make('button', card.title, { type: 'button', class: 'todo-card-title' });
          view.addEventListener('click', () => {
            selectedItem = { kind: 'card', id: card.id };
            shared.showDetail(detail, entry, { onClose: () => { selectedItem = null; } });
          });
          item.append(view);
          if (card.due) item.append(make('p', 'Date: ' + dateKey(card.due)));
          item.append(make('a', 'Open card', { href: card.url, target: '_blank', rel: 'noopener noreferrer' }));
          list.append(item);
        }
        mined.append(list);
      }
      for (const name of responsibilityNames.filter(name => name !== 'HOLA')) filterButton(filters, name, name, labelInfo(name)?.color);
      filterButton(filters, unclassifiedFilter, 'Unclassified');
      left.append(filters);
      middle.append(make('h3', 'Active tasks'));
      const controls = make('div', '', { class: 'todo-dashboard-controls' });
      const searchLabel = make('label', 'Search tasks ');
      const searchInput = make('input', '', { type: 'search', 'aria-label': 'Search task titles and descriptions' });
      searchInput.value = search;
      searchInput.addEventListener('input', () => {
        const position = searchInput.selectionStart;
        search = searchInput.value; render(currentData, current);
        const replacement = host.querySelector('input[type="search"]');
        replacement.focus(); if (position !== null) replacement.setSelectionRange(position, position);
      });
      searchLabel.append(searchInput);
      const sortLabel = make('label', 'Sort ');
      const sortSelect = make('select', '', { 'aria-label': 'Sort tasks' });
      for (const [value, name] of [['priority', 'Priority'], ['due', 'Due date'], ['responsibility', 'Responsibility'], ['position', 'Trello list order']]) {
        sortSelect.append(make('option', name, { value }));
      }
      sortSelect.value = sort;
      sortSelect.addEventListener('change', () => { sort = sortSelect.value; render(currentData, current); host.querySelector('select[aria-label="Sort tasks"]').focus(); });
      sortLabel.append(sortSelect); controls.append(searchLabel, sortLabel); middle.append(controls);
      const matches = card => matchesResponsibility(card, selected) &&
        (card.title + '\n' + card.description).toLocaleLowerCase('en-NZ').includes(search.toLocaleLowerCase('en-NZ').trim());
      const listOrder = new Map((data?.lists || []).map((list, index) => [list.id, index]));
      const trelloOrder = (a, b) => (listOrder.get(a.listId) ?? 9999) - (listOrder.get(b.listId) ?? 9999) || a.position - b.position;
      const compare = (a, b) => {
        if (sort === 'due') return (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || trelloOrder(a, b);
        if (sort === 'responsibility') return [...responsibilities(a)].join(' ').localeCompare([...responsibilities(b)].join(' ')) || trelloOrder(a, b);
        if (sort === 'priority') return Number(result.attention(b)) - Number(result.attention(a)) ||
          (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || trelloOrder(a, b);
        return trelloOrder(a, b);
      };
      const detail = make('section', '', { class: 'todo-detail', hidden: '', 'aria-label': 'Task and meeting details' });
      function group(parent, key, title, cards, openSet, emptyText, events = [], projects = null) {
        const box = make('details', '', { class: 'todo-group' });
        box.open = openSet.has(key);
        box.addEventListener('toggle', () => {
          if (!box.isConnected) return;
          if (box.open) openSet.add(key); else openSet.delete(key);
          if (box.open) shared.activateVisibleChecklists(box);
        });
        const partial = missingLists.length || !hasMeetings && ['today', 'week'].includes(key);
        const size = !data ? '?' : cards.length + events.length + (partial ? '+?' : '');
        box.append(make('summary', title + ' (' + size + ')'));
        if (projects?.size) {
          for (const [name, entries] of projects) {
            group(box, key + ':' + name, name, entries, expandedProjects);
          }
        } else {
          const list = make('ul', '', { class: 'todo-cards' });
          for (const card of cards) list.append(cardNode(card, today, detail,
            value => { selectedItem = { kind: 'card', id: value.id }; }, () => { selectedItem = null; }));
          for (const event of events) list.append(shared.meetingNode(event, today, detail,
            value => { selectedItem = { kind: 'meeting', id: value.id }; }, () => { selectedItem = null; }));
          if (list.childNodes.length) box.append(list);
          else box.append(make('p', data ? emptyText || 'No items.' : 'Trello data unavailable.'));
        }
        if (!hasMeetings && ['today', 'week'].includes(key)) box.append(make('p', 'Meeting list unavailable in Trello.'));
        parent.append(box);
      }
      const meetingMatches = event => matchesResponsibility(event.card, selected) &&
        (event.card.title + '\n' + event.card.description + '\n' + event.location)
          .toLocaleLowerCase('en-NZ').includes(search.toLocaleLowerCase('en-NZ').trim());
      const cardCategory = card => {
        if (summaryFilter === 'today' && card.dueDate === today) return 'today';
        if (summaryFilter === 'week' && card.dueDate > today && card.dueDate <= result.weekEnd) return 'week';
        if (result.attention(card)) return 'attention';
        if (card.dueDate === today) return 'today';
        if (card.dueDate > today && card.dueDate <= result.weekEnd) return 'week';
        if (card.role === 'waiting') return 'waiting';
        return projectFor(card)?.category || 'other';
      };
      const cardVisible = card => !summaryFilter || summaryFilter === 'outstanding' ||
        summaryFilter === 'attention' && result.attention(card) ||
        summaryFilter === 'today' && card.dueDate === today ||
        summaryFilter === 'week' && card.dueDate > today && card.dueDate <= result.weekEnd;
      const eventCategory = event => event.date === today ? 'today' :
        event.date > today && event.date <= result.weekEnd ? 'week' : 'waiting';
      const eventVisible = event => !summaryFilter || summaryFilter === 'today' && event.date === today ||
        summaryFilter === 'week' && event.date > today && event.date <= result.weekEnd;
      for (const [key, title] of [['attention', 'Needs attention'], ['today', 'Today'], ['week', 'This week'],
        ['other', 'Other outstanding tasks'], ['curriculum', 'Curriculum Development'],
        ['appbuilding', 'App Building'], ['waiting', 'Waiting / follow-up']]) {
        const cards = result.active.filter(card => cardCategory(card) === key && cardVisible(card) && matches(card)).sort(compare);
        const events = result.meetings.all.filter(event => eventCategory(event) === key && eventVisible(event) && meetingMatches(event));
        const projects = ['curriculum', 'appbuilding'].includes(key) ? new Map() : null;
        if (projects) for (const card of cards) {
          const name = projectFor(card).name;
          if (!projects.has(name)) projects.set(name, []);
          projects.get(name).push(card);
        }
        group(middle, key, title, cards, expandedGroups, undefined, events, projects);
      }
      if (!summaryFilter && (selected === pgcFilter || selected.startsWith('PGC - '))) {
        const cards = result.groups.completedActive.filter(card => card.role === 'pgc' && matches(card) &&
          matchesCompletionDate(card, completedFrom, completedTo)).sort(compare);
        group(middle, 'pgcCompleted', 'Completed PGC tasks', cards, expandedGroups);
      }
      right.append(make('h3', 'Progress and details'));
      const dateControls = make('div', '', { class: 'todo-dashboard-controls' });
      for (const [name, value] of [['from', completedFrom], ['to', completedTo]]) {
        const label = make('label', 'Completed ' + name + ' ');
        const input = make('input', '', { type: 'date', 'aria-label': 'Completed ' + name });
        input.value = value;
        input.addEventListener('change', () => {
          if (name === 'from') completedFrom = input.value; else completedTo = input.value;
          render(currentData, current); host.querySelector('input[aria-label="Completed ' + name + '"]').focus();
        });
        label.append(input); dateControls.append(label);
      }
      right.append(dateControls);
      if (completedFrom || completedTo) right.append(make('p', completedFrom && completedTo && completedFrom > completedTo
        ? 'The completion start date must not be after the end date.'
        : 'Only verified completion dates are included; cards without a verified date are omitted.',
      { role: completedFrom && completedTo && completedFrom > completedTo ? 'alert' : 'status' }));
      const matchesCompleted = card => matches(card) && matchesCompletionDate(card, completedFrom, completedTo);
      const completedPgc = result.groups.completedActive.filter(card => card.role === 'pgc');
      const doneToday = [...result.groups.doneToday, ...completedPgc.filter(card =>
        card.completionActivity === 'verified' && card.completedAt && dateKey(card.completedAt) === today)];
      group(right, 'doneToday', 'Completed today', doneToday.filter(matchesCompleted), expandedGroups, 'No matching completions verified today.');
      group(right, 'doneOther', 'Awaiting filing / unverified', result.groups.doneOther.filter(matchesCompleted), expandedGroups);
      group(right, 'completedActive', 'Completed in active lists',
        result.groups.completedActive.filter(card => card.role !== 'pgc').filter(matchesCompleted), expandedGroups);
      const filed = make('details', '', { class: 'todo-group' });
      filed.addEventListener('toggle', () => {
        if (!filed.isConnected) return;
        if (filed.open) expandedGroups.add('filed'); else expandedGroups.delete('filed');
        if (filed.open) shared.activateVisibleChecklists(filed);
      });
      filed.append(make('summary', 'Completed by responsibility'));
      for (const list of (data?.lists || []).filter(list => list.role === 'filed' || list.role === 'pgc')) {
        const cards = allCards.filter(card => card.listId === list.id && (list.role === 'filed' || card.dueComplete))
          .filter(matchesCompleted).sort(compare);
        group(filed, list.id, list.name, cards, expandedFiled);
      }
      filed.open = expandedGroups.has('filed');
      if (!data) filed.append(make('p', 'Trello data unavailable.'));
      right.append(filed, detail);
      if (selectedCard && matches(selectedCard) &&
          (!['done', 'filed'].includes(selectedCard.role) && !selectedCard.dueComplete ||
            matchesCompletionDate(selectedCard, completedFrom, completedTo))) {
        shared.showDetail(detail, selectedCard, { focus: false, onClose: () => { selectedItem = null; } });
      } else if (selectedMeeting && meetingMatches(selectedMeeting)) shared.showMeetingDetail(detail, selectedMeeting, {
        focus: false, onClose: () => { selectedItem = null; }
      });
      else if (selectedItem) selectedItem = null;
      shared.activateVisibleChecklists(body);
    }
    const load = () => shared.refreshData(api);
    shared.ensureData(api);
    const unsubscribe = shared.subscribe(current => {
      if (disposed || !host.isConnected) return;
      refresh.disabled = current.loading;
      if (current.actionError) {
        status.setAttribute('role', 'alert');
        status.textContent = current.actionError + (current.error ? ' Trello refresh unavailable: ' + current.error : '');
      } else if (current.error) {
        status.setAttribute('role', 'alert');
        status.textContent = 'Trello unavailable: ' + current.error +
          (current.lastRefresh ? ' Last successful refresh: ' + current.lastRefresh + '.' : '');
      } else {
        status.setAttribute('role', 'status');
        status.textContent = current.loading ? 'Refreshing live Trello tasks…' +
          (current.lastRefresh ? ' Last successful refresh: ' + current.lastRefresh : '') :
          current.data ? 'Connected · Last refreshed: ' + current.lastRefresh +
            shared.writeConnectionMessage(current.data) : 'Connecting to Trello…';
      }
      if (current.data) {
        const missing = ['APP BUILD', 'CURRICULUM DEVELOPMENT', ...staff.map(name => 'PGC - ' + name)]
          .filter(name => !current.data.lists.some(list => labelKey(list.name) === name));
        if (missing.length) {
          status.setAttribute('role', 'alert');
          status.textContent += ' · Counts incomplete: missing Trello lists ' + missing.join(', ') + '.';
        }
      }
      if (current.data || !current.loading) render(current.data, current);
    });
    refresh.addEventListener('click', () => { shared.clearActionError(); load(); });
    const onVisible = () => { if (!host.isConnected) dispose(); else if (!document.hidden) load(); };
    function dispose() { disposed = true; unsubscribe(); document.removeEventListener('visibilitychange', onVisible); }
    document.addEventListener('visibilitychange', onVisible);
    return dispose;
  }
  const api = { mount, model, projectFor, responsibilities, matchesResponsibility, matchesCompletionDate, allFilter, unclassifiedFilter };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.plannerTodoDashboard = api;
})(globalThis);
