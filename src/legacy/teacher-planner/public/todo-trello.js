((root) => {
  'use strict';
  const dateKey = value => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(new Date(value));
  const dateLabel = value => new Intl.DateTimeFormat('en-NZ', {
    timeZone: 'Pacific/Auckland', day: 'numeric', month: 'short', year: 'numeric'
  }).format(new Date(value));
  const timeLabel = value => new Intl.DateTimeFormat('en-NZ', {
    timeZone: 'Pacific/Auckland', dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(value));
  function writeConnectionMessage(data) {
    if (data.writeStatus === 'expiring-soon' && data.writeExpiresAt) {
      return ' · Completion access expires ' + timeLabel(data.writeExpiresAt) + '. Renew the Trello write token.';
    }
    if (data.writeStatus === 'expiry-unknown') return ' · Completion access is available, but its expiry could not be verified.';
    if (data.writeStatus === 'expired' || data.writeStatus === 'expired-or-revoked') {
      return ' · Completion access expired or was revoked. Renew the Trello write token; read-only access remains available.';
    }
    return data.writeAvailable ? '' : ' · Completion unavailable (read-only)';
  }
  const make = (tag, text, attrs = {}) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  const state = { data: null, error: '', lastRefresh: '', loading: false, actionError: '', completing: new Set() };
  const listeners = new Set();
  const editors = new Map();
  let pending, completionApi, getCsrf;
  function configureCompletion(api, csrf) { completionApi = api; getCsrf = csrf; }
  function clearActionError() { state.actionError = ''; }
  function notify() { for (const listener of listeners) listener(state); }
  function subscribe(listener) {
    listeners.add(listener);
    listener(state);
    return () => listeners.delete(listener);
  }
  async function refreshData(api) {
    if (pending) return pending;
    state.loading = true; state.error = ''; notify();
    pending = Promise.resolve().then(async () => {
      try {
        const response = await fetch(api + 'todo-trello', { credentials: 'same-origin', cache: 'no-store',
          signal: AbortSignal.timeout(60000) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Trello is unavailable.');
        if (data.status !== 'ok' || !Array.isArray(data.lists) || !Number.isFinite(Date.parse(data.fetchedAt))) {
          throw new Error('Trello returned an invalid response.');
        }
        groupCards(data.lists, dateKey(Date.now()));
        for (const editor of editors.values()) if (!editor.loading) editor.checklists = null;
        state.data = data; state.error = ''; state.lastRefresh = timeLabel(data.fetchedAt);
      } catch (error) {
        console.warn('Trello ToDo refresh failed.');
        state.data = null; state.error = error.message || 'Trello is unavailable.';
      } finally {
        state.loading = false; pending = null; notify();
      }
    });
    return pending;
  }
  function ensureData(api) {
    return state.data ? Promise.resolve() : refreshData(api);
  }

  async function completeCard(card) {
    if (state.completing.has(card.id) || !state.data?.writeAvailable || !completionApi || !getCsrf) return;
    state.completing.add(card.id); state.actionError = ''; notify();
    let failure = '';
    try {
      const send = async allowIncomplete => {
        const response = await fetch(completionApi + 'todo-trello/cards/' + encodeURIComponent(card.id) + '/complete', {
          method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(90000),
          headers: { 'Content-Type': 'application/json', 'x-planner-csrf': getCsrf() },
          body: JSON.stringify({ listId: card.listId, ...(allowIncomplete ? { allowIncomplete: true } : {}) })
        });
        return { response, result: await response.json() };
      };
      let { response, result } = await send(false);
      if (result.incompleteChecklists) {
        if (!globalThis.confirm('This task has incomplete checklist items. Complete it anyway?')) {
          failure = 'Completion cancelled; checklist items remain incomplete.';
        } else ({ response, result } = await send(true));
      }
      if (!failure && (!response.ok || result.status !== 'ok')) throw new Error(result.error || 'Completion could not be verified.');
    } catch (error) {
      console.warn('Trello ToDo completion failed.');
      failure = error.message || 'Completion could not be verified. Check Trello before retrying.';
    }
    if (pending) await pending;
    await refreshData(completionApi);
    state.completing.delete(card.id);
    const completedList = state.data?.lists.find(list =>
      card.role === 'pgc' ? list.role === 'pgc' && list.id === card.listId : list.role === 'done');
    const completed = completedList?.cards.find(entry => entry.id === card.id);
    state.actionError = failure || (state.error ? 'Completion was verified, but the refreshed Trello state is unavailable. Retry refresh.' :
      !completed || !completed.dueComplete || completed.completionActivity !== 'verified' || !completed.completedAt ||
        dateKey(completed.completedAt) !== dateKey(Date.now())
        ? 'Completion was verified, but its completion date could not be verified. Refresh or check Trello.' : '');
    notify();
  }

  async function undoCard(card) {
    if (state.completing.has(card.id) || !state.data?.writeAvailable || !completionApi || !getCsrf) return;
    state.completing.add(card.id); state.actionError = ''; notify();
    let failure = '';
    try {
      const response = await fetch(completionApi + 'todo-trello/cards/' + encodeURIComponent(card.id) + '/undo', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(90000),
        headers: { 'Content-Type': 'application/json', 'x-planner-csrf': getCsrf() },
        body: JSON.stringify({ listId: card.listId })
      });
      const result = await response.json();
      if (!response.ok || result.status !== 'ok') throw new Error(result.error || 'Undo could not be verified.');
    } catch (error) {
      console.warn('Trello ToDo undo failed.');
      failure = error.message || 'Undo could not be verified. Check Trello before retrying.';
    }
    if (pending) await pending;
    await refreshData(completionApi);
    state.completing.delete(card.id);
    state.actionError = failure || (state.error ? 'Undo was verified, but the refreshed Trello state is unavailable.' : '');
    notify();
  }

  function aucklandDue(date) {
    const target = Date.parse(date + 'T23:59:00Z');
    if (!Number.isFinite(target)) throw new Error('Choose a valid due date.');
    let instant = target;
    const format = new Intl.DateTimeFormat('en-GB', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit',
      day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    for (let i = 0; i < 2; i++) {
      const parts = Object.fromEntries(format.formatToParts(new Date(instant)).map(part => [part.type, part.value]));
      instant += target - Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    }
    return new Date(instant).toISOString();
  }

  async function cardRequest(card, suffix, method = 'GET', body) {
    const response = await fetch(completionApi + 'todo-trello/cards/' + encodeURIComponent(card.id) + suffix, {
      method, credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(30000),
      ...(method === 'GET' ? {} : { headers: { 'Content-Type': 'application/json', 'x-planner-csrf': getCsrf() },
        body: JSON.stringify(body) })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Trello task details are unavailable.');
    return data;
  }

  function taskEditor(card, container, titleButton, detailsButton, cardElement) {
    for (const event of ['input', 'change', 'focusout']) {
      container.addEventListener(event, e => e.stopPropagation());
    }
    let editor = editors.get(card.id);
    if (!editor) {
      editor = { open: false, description: card.description, due: card.due ? dateKey(card.due) : '',
        originalDescription: card.description, originalDue: card.due, checklists: null, error: '', loading: false, itemDrafts: {} };
      editors.set(card.id, editor);
    } else if (!editor.loading && editor.description === editor.originalDescription &&
        editor.due === (editor.originalDue ? dateKey(editor.originalDue) : '')) {
      editor.description = card.description;
      editor.originalDescription = card.description;
      editor.due = card.due ? dateKey(card.due) : '';
      editor.originalDue = card.due;
    }
    const writable = Boolean(state.data?.writeAvailable && completionApi && getCsrf);
    async function load() {
      editor.loading = true; editor.error = ''; draw();
      try { editor.checklists = (await cardRequest(card, '/details')).checklists; }
      catch (error) { console.warn('Trello checklist read failed.'); editor.error = error.message; }
      finally { editor.loading = false; draw(); notify(); }
    }
    async function change(suffix, method, body) {
      editor.loading = true; editor.error = ''; draw();
      try { await cardRequest(card, suffix, method, body); await load(); return !editor.error; }
      catch (error) { console.warn('Trello task update failed.'); editor.error = error.message; editor.loading = false; draw(); return false; }
    }
    function draw() {
      container.hidden = !editor.open;
      titleButton.setAttribute('aria-expanded', String(editor.open));
      detailsButton.setAttribute('aria-expanded', String(editor.open));
      detailsButton.textContent = editor.open ? 'Hide details & checklist' : 'Show details & checklist';
      detailsButton.setAttribute('aria-label', detailsButton.textContent + ': ' + card.title);
      if (!editor.open) return;
      container.replaceChildren();
      const description = make('textarea', '', { 'aria-label': 'Task description and notes' });
      description.value = editor.description; description.disabled = !writable || editor.loading;
      description.addEventListener('input', () => { editor.description = description.value; });
      const due = make('input', '', { type: 'date', 'aria-label': 'Task due date' });
      due.value = editor.due; due.disabled = !writable || editor.loading;
      due.addEventListener('input', () => { editor.due = due.value; });
      const descLabel = make('label', 'Description and notes '), dueLabel = make('label', 'Due date (New Zealand time) ');
      descLabel.append(description); dueLabel.append(due); container.append(descLabel, dueLabel);
      const save = make('button', 'Save task details', { type: 'button' });
      save.disabled = !writable || editor.loading;
      save.addEventListener('click', async () => {
        editor.loading = true; editor.error = ''; draw();
        try {
          const nextDue = editor.due === (editor.originalDue ? dateKey(editor.originalDue) : '')
            ? editor.originalDue : editor.due ? aucklandDue(editor.due) : null;
          await cardRequest(card, '/details', 'PUT', { description: editor.description, due: nextDue,
            expectedDescription: editor.originalDescription, expectedDue: editor.originalDue });
          editor.originalDescription = editor.description; editor.originalDue = nextDue;
          await refreshData(completionApi);
        } catch (error) { console.warn('Trello task details save failed.'); editor.error = error.message; }
        finally { editor.loading = false; draw(); notify(); }
      });
      container.append(save);
      sourceLinks(container, editor.description);
      if (editor.error) container.append(make('p', editor.error, { role: 'alert' }));
      if (editor.loading) container.append(make('p', 'Updating Trello…', { role: 'status' }));
      const reload = make('button', 'Refresh checklists', { type: 'button' });
      reload.disabled = editor.loading;
      reload.addEventListener('click', load); container.append(reload);
      if (editor.checklists && !editor.checklists.length) container.append(make('p', 'No checklists on this card.'));
      for (const list of editor.checklists || []) {
        const section = make('section', '', { class: 'todo-checklist' });
        const completed = list.items.filter(item => item.state === 'complete').length;
        section.append(make('h4', list.name), make('p', completed + ' of ' + list.items.length + ' complete'));
        for (const item of list.items) {
          const row = make('div', '', { class: 'todo-checklist-item' });
          const check = make('input', '', { type: 'checkbox', 'aria-label': 'Complete checklist item: ' + item.name });
          check.checked = item.state === 'complete'; check.disabled = !writable || editor.loading;
          check.addEventListener('change', () => change('/checklists/' + list.id + '/items/' + item.id, 'PUT',
            { state: check.checked ? 'complete' : 'incomplete', expectedState: item.state }));
          const input = make('input', '', { type: 'text', 'aria-label': 'Checklist item name' });
          input.value = editor.itemDrafts[item.id] ?? item.name; input.disabled = !writable || editor.loading;
          input.addEventListener('input', () => { editor.itemDrafts[item.id] = input.value; });
          const rename = make('button', 'Save item', { type: 'button' }); rename.disabled = !writable || editor.loading;
          rename.addEventListener('click', async () => {
            if (await change('/checklists/' + list.id + '/items/' + item.id, 'PUT', { name: input.value, expectedName: item.name })) {
              delete editor.itemDrafts[item.id]; notify();
            }
          });
          row.append(check, input, rename); section.append(row);
        }
        const addInput = make('input', '', { type: 'text', 'aria-label': 'New checklist item' });
        addInput.value = editor.itemDrafts[list.id] || ''; addInput.disabled = !writable || editor.loading;
        addInput.addEventListener('input', () => { editor.itemDrafts[list.id] = addInput.value; });
        const add = make('button', 'Add item', { type: 'button' }); add.disabled = !writable || editor.loading;
        add.addEventListener('click', async () => {
          if (await change('/checklists/' + list.id + '/items', 'POST', { name: addInput.value })) {
            editor.itemDrafts[list.id] = ''; notify();
          }
        });
        section.append(addInput, add); container.append(section);
      }
      container.append(make('a', 'Open Trello card', { href: card.url, target: '_blank', rel: 'noopener noreferrer' }));
    }
    function toggle() {
      editor.open = !editor.open;
      if (editor.open && !editor.checklists && !editor.loading) load(); else draw();
    }
    titleButton.addEventListener('click', toggle);
    detailsButton.addEventListener('click', toggle);
    cardElement.addEventListener('click', event => {
      if (!event.target.closest('button, input, textarea, select, a, label, .todo-task-editor')) toggle();
    });
    draw();
    if (editor.open && !editor.checklists && !editor.loading && !editor.error) load();
  }

  function labels(parent, card) {
    if (!card.labels.length) return;
    const container = make('div', '', { class: 'todo-labels term-trello-cards' });
    for (const label of card.labels) {
      const attrs = { class: 'term-trello-label' };
      if (label.color) attrs['data-trello-colour'] = label.color;
      const span = make('span', label.name || (label.color || 'Uncoloured') + ' label', attrs);
      span.title = 'Trello colour: ' + (label.color || 'uncoloured');
      container.append(span);
    }
    parent.append(container);
  }
  function sourceLinks(detail, description) {
    const links = new Set((description.match(/https:\/\/[^\s<>"\])]+/g) || []).map(value => value.replace(/[.,;!?]+$/, '')));
    for (const link of links) {
      try {
        const parsed = new URL(link);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) continue;
        const paragraph = make('p', '', { class: 'todo-source-link' });
        paragraph.append(make('a', 'Open source link', { href: parsed.href, target: '_blank', rel: 'noopener noreferrer' }));
        detail.append(paragraph);
      } catch { console.warn('An invalid source link was ignored.'); }
    }
  }
  function isMeetingCard(card) {
    return card.role === 'meetings' || (card.labels || []).some(label =>
      label.name.trim().toLocaleUpperCase('en-NZ') === 'MEETINGS');
  }
  function showDetail(detail, card, { focus = true, onClose = () => {} } = {}) {
    detail.replaceChildren();
    const heading = make('h3', card.title);
    const close = make('button', 'Close details', { type: 'button' });
    close.addEventListener('click', () => { detail.hidden = true; onClose(); });
    detail.append(heading, close); labels(detail, card);
    if (card.role === 'filed' && card.listName) detail.append(make('p', 'Filed under: ' + card.listName));
    else if (!(card.role === 'meetings' && meetingMetadata(card).responsibility) &&
      !card.labels.some(label => label.name.trim() && label.name.trim().toLocaleUpperCase('en-NZ') !== 'MEETINGS')) {
      detail.append(make('p', 'Responsibility: not assigned'));
    }
    const status = card.role === 'filed' ? 'Filed as completed' :
      card.role === 'done' ? 'Currently in DONE' : card.dueComplete ? 'Marked complete in an active list' :
        ({ urgent: 'Urgent', todo: 'To do', doing: 'Doing', waiting: 'Waiting / follow-up',
          meetings: 'Meeting — not confirmed complete' }[card.role] || card.role);
    if (status) detail.append(make('p', 'Status: ' + status));
    if (!isMeetingCard(card) && card.start) detail.append(make('p', 'Starts: ' + timeLabel(card.start)));
    if (!isMeetingCard(card) && card.due) detail.append(make('p', 'Due: ' + timeLabel(card.due)));
    if (card.completedAt) detail.append(make('p', 'Completed: ' + timeLabel(card.completedAt)));
    detail.append(make('p', card.description || 'No description.', { class: 'todo-description' }),
      make('a', 'Open original Trello card', { href: card.url, target: '_blank', rel: 'noopener noreferrer' }));
    sourceLinks(detail, card.description);
    detail.hidden = false;
    if (focus) { detail.scrollIntoView({ block: 'nearest' }); close.focus(); }
  }
  function cardNode(card, today, detail, onSelect = () => {}, onClose = () => {}, displayDetail = showDetail) {
    const item = make('li', '', { class: 'todo-card' +
      (isMeetingCard(card) ? ' todo-card-meeting' :
        ['done', 'filed'].includes(card.role) || card.dueComplete ? ' todo-card-completed' :
        card.role === 'urgent' || card.dueDate && card.dueDate < today ? ' todo-card-urgent' :
          card.dueDate ? ' todo-card-due' : '') });
    const row = make('div', '', { class: 'todo-card-heading' });
    const active = ['urgent', 'todo', 'doing', 'waiting', 'meetings', 'appbuild', 'pgc'].includes(card.role) ||
      card.role === 'done' && !card.dueComplete;
    const completed = Boolean(card.dueComplete || card.role === 'filed');
    const processing = state.completing.has(card.id);
    const assessmentControlled = card.assessmentCompletionMode === 'assessment';
    const enabled = (active || completed) && !assessmentControlled && state.data?.writeAvailable && !processing && !!completionApi && !!getCsrf;
    const checkbox = make('input', '', { type: 'checkbox', 'aria-label': processing ? 'Completing ' + card.title :
      enabled ? (completed ? 'Undo completion: ' : card.role === 'done' ? 'Finish completion: ' : 'Complete: ') + card.title :
        assessmentControlled ? 'Complete this task in Assessment Manager' :
          active ? 'Completion unavailable in read-only mode' : 'Completed card' });
    checkbox.disabled = !enabled;
    checkbox.checked = completed;
    for (const event of ['input', 'focusout']) checkbox.addEventListener(event, e => e.stopPropagation());
    checkbox.addEventListener('change', event => {
      event.stopPropagation();
      if (checkbox.checked) completeCard(card);
      else undoCard(card);
    });
    const button = make('button', card.title, { type: 'button', class: 'todo-card-title' });
    const expanded = make('div', '', { class: 'todo-task-editor', hidden: '' });
    const detailsButton = make('button', '', { type: 'button', class: 'todo-card-details-toggle' });
    if (isMeetingCard(card)) button.addEventListener('click', () => { onSelect(card); displayDetail(detail, card, { onClose }); });
    else taskEditor(card, expanded, button, detailsButton, item);
    row.append(checkbox, button); item.append(row); labels(item, card);
    const flags = [];
    if (assessmentControlled && active) flags.push('Complete in Assessment Manager; automatic Trello update is not yet available');
    if (processing) flags.push('Completing in Trello…');
    else if (card.role === 'done' && !card.dueComplete) flags.push('Incomplete in DONE; finish completion');
    else if (active && card.dueComplete) flags.push('Marked complete');
    if (card.role === 'urgent') flags.push('Urgent');
    if (card.role === 'waiting') flags.push('Waiting / follow-up');
    if (card.role === 'doing') flags.push('Doing');
    if (!isMeetingCard(card) && card.due) flags.push((card.dueDate < today && !card.dueComplete && !['done', 'filed'].includes(card.role) ? 'Overdue: ' :
      card.dueDate === today ? 'Due today: ' : 'Due: ') + dateLabel(card.due));
    if ((card.role === 'done' || card.role === 'pgc' && card.dueComplete) && card.completionActivity !== 'verified') flags.push(
      card.completionActivity === 'unavailable' ? 'Completion activity unavailable' : 'Completion date not verified');
    if (card.completedAt) flags.push('Completed ' + timeLabel(card.completedAt));
    if (flags.length) item.append(make('p', flags.join(' · '), { class: 'todo-card-flags' }));
    if (!isMeetingCard(card)) item.append(detailsButton);
    item.append(make('a', 'Open card', { href: card.url, target: '_blank', rel: 'noopener noreferrer' }));
    if (!isMeetingCard(card)) item.append(expanded);
    return item;
  }

  function todayTasks(groups, today) {
    return [...groups.urgent.filter(card => card.dueDate === today), ...groups.today];
  }

  function urgentReference(card, detail, onSelect = () => {}, onClose = () => {}) {
    const item = cardNode(card, dateKey(Date.now()), detail, onSelect, onClose);
    item.append(make('p', 'Also shown in URGENT.', { class: 'todo-card-flags' }));
    return item;
  }

  function minedStatus(card) {
    const values = [...(card.description || '').matchAll(/^\s*status:[ \t]*(.*?)[ \t]*$/gim)]
      .map(match => match[1].trim().toLowerCase());
    if (!values.length) return '';
    if (values.length !== 1 || !['mandatory', 'optional'].includes(values[0])) return 'Status unclear — check Trello';
    return values[0] === 'mandatory' ? 'Mandatory' : 'Optional';
  }

  function appendMinedAlerts(parent, cards, available) {
    parent.append(make('h4', 'MINED — DEADLINE ALERTS (' + (available ? cards.length : '?') + ')',
      { class: 'todo-mined-heading' }));
    if (!available) {
      parent.append(make('p', 'MINED reference list unavailable in Trello.'));
      return;
    }
    if (!cards.length) return;
    const list = make('ul', '', { class: 'todo-cards' });
    for (const card of cards) {
      const item = make('li', '', { class: 'todo-card todo-card-mined' });
      const indicator = make('p', '', { class: 'todo-mined-indicator' });
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'M12 3a6 6 0 0 0-6 6v4l-2 3h16l-2-3V9a6 6 0 0 0-6-6ZM10 19h4');
      icon.append(path);
      indicator.append(icon, document.createTextNode(' MINED deadline'));
      item.append(indicator, make('strong', card.title), make('p', 'Deadline: ' + dateLabel(card.due)));
      const classification = minedStatus(card);
      if (classification) item.append(make('p', classification));
      item.append(make('a', 'Open original Trello card', { href: card.url, target: '_blank', rel: 'noopener noreferrer' }));
      list.append(item);
    }
    parent.append(list);
  }

  function meetingMetadata(card) {
    const fields = new Map(), errors = [];
    for (const line of (card.description || '').split(/\r?\n/)) {
      const match = /^(start|end|location|source|responsibility|status|time status):\s*(.*?)\s*$/i.exec(line.trim());
      if (!match) continue;
      const key = match[1].toLowerCase();
      if (fields.has(key)) { errors.push('Duplicate ' + key + ' field'); fields.set(key, null); }
      else fields.set(key, match[2]);
    }
    function timestamp(key) {
      const value = fields.get(key);
      if (!value || /^(unspecified|unconfirmed)$/i.test(value)) return null;
      const match = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(value);
      const date = match && new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
      if (!match || date.getUTCFullYear() !== Number(match[1]) || date.getUTCMonth() !== Number(match[2]) - 1 ||
          date.getUTCDate() !== Number(match[3]) || !Number.isFinite(Date.parse(value))) {
        errors.push('Invalid ' + key + ' timestamp'); return null;
      }
      return value;
    }
    const start = timestamp('start');
    let end = timestamp('end');
    if (end && (!start || Date.parse(end) < Date.parse(start))) {
      errors.push('End requires a valid earlier start'); end = null;
    }
    let url = null;
    const source = fields.get('source');
    if (source && !/^unspecified$/i.test(source)) {
      try {
        const parsed = new URL(source);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Invalid source');
        url = parsed.href;
      } catch { errors.push('Invalid source URL'); }
    }
    const responsibility = fields.get('responsibility') || '';
    const provisional = ['start', 'end', 'status', 'time status'].some(key =>
      /^(unconfirmed|provisional|tentative)$/i.test(fields.get(key) || ''));
    return { start, end, location: fields.get('location') || '', responsibility, url, errors, provisional };
  }

  function meetingViews(groups, today) {
    const all = groups.meetings.map(card => {
      const metadata = meetingMetadata(card);
      return { id: card.id, card, ...metadata, date: metadata.start ? dateKey(metadata.start) : '' };
    }).sort((a, b) => a.start && b.start ? Date.parse(a.start) - Date.parse(b.start) || a.card.position - b.card.position :
      a.start ? -1 : b.start ? 1 : a.card.position - b.card.position);
    return { all, upcoming: all.filter(meeting => meeting.date >= today),
      today: all.filter(meeting => meeting.date === today) };
  }

  function showMeetingDetail(detail, meeting, { focus = true, onClose = () => {} } = {}) {
    showDetail(detail, meeting.card, { focus: false, onClose });
    detail.append(make('p', meeting.start ? 'Scheduled: ' + timeLabel(meeting.start) +
      (meeting.end ? ' – ' + timeLabel(meeting.end) : '') : 'Meeting time not confirmed.'));
    if (meeting.location) detail.append(make('p', 'Location: ' + meeting.location));
    if (meeting.provisional) detail.append(make('p', 'Meeting time is provisional or unconfirmed.'));
    if (meeting.responsibility) detail.append(make('p', 'Primary responsibility: ' + meeting.responsibility));
    if (meeting.errors.length) detail.append(make('p', 'Meeting metadata needs review: ' + meeting.errors.join('; ') + '.'));
    if (meeting.url) detail.append(make('a', 'Open original event', {
      href: meeting.url, target: '_blank', rel: 'noopener noreferrer'
    }));
    detail.hidden = false;
    if (focus) {
      detail.scrollIntoView({ block: 'nearest' });
      detail.querySelector('button').focus();
    }
  }

  function meetingNode(meeting, today, detail, onSelect = () => {}, onClose = () => {}) {
    const indicator = () => {
      const line = make('p', '', { class: 'todo-meeting-indicator' });
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('aria-hidden', 'true');
      for (const [tag, attrs] of [['rect', { x: '3', y: '5', width: '18', height: '16', rx: '2' }],
        ['path', { d: 'M3 10h18M8 3v4M16 3v4' }]]) {
        const element = document.createElementNS('http://www.w3.org/2000/svg', tag);
        for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
        icon.append(element);
      }
      line.append(icon, document.createTextNode(' Meeting · ' +
        (meeting.start ? timeLabel(meeting.start) : 'Time not confirmed')));
      return line;
    };
    const item = cardNode(meeting.card, today, detail, () => onSelect(meeting), onClose,
      (_detail, _card, options) => showMeetingDetail(detail, meeting, options));
    item.classList.add('todo-card-meeting');
    item.prepend(indicator());
    if (meeting.provisional) item.append(make('p', 'Time provisional or unconfirmed', { class: 'todo-meeting-indicator' }));
    if (meeting.end) item.append(make('p', 'Ends: ' + timeLabel(meeting.end)));
    if (meeting.location) item.append(make('p', meeting.location));
    if (meeting.responsibility) item.append(make('p', 'Primary responsibility: ' + meeting.responsibility));
    if (meeting.end && Date.parse(meeting.end) < Date.now()) item.append(make('p', 'Ended — attendance not confirmed.'));
    if (meeting.errors.length) item.append(make('p', 'Meeting metadata needs review: ' + meeting.errors.join('; ') + '.'));
    if (meeting.url) item.append(make('a', 'Open original event', { href: meeting.url, target: '_blank', rel: 'noopener noreferrer' }));
    return item;
  }

  function groupCards(lists, today) {
    const groups = { urgent: [], today: [], upcoming: [], todo: [], doing: [], waiting: [],
      doneToday: [], doneOther: [], completedActive: [], meetings: [], minedToday: [], minedUpcoming: [] };
    const seen = new Set();
    let outstanding = 0;
    for (const list of lists) {
      if (list.role === 'filed') continue;
      for (const card of list.cards) {
        if (seen.has(card.id)) throw new Error('Trello returned a card in more than one list. Refresh to retry.');
        seen.add(card.id);
        const dueDate = card.due ? dateKey(card.due) : '';
        const entry = { ...card, dueDate, role: list.role, listId: list.id, listName: list.name };
        if (list.role === 'mined') {
          if (dueDate === today) groups.minedToday.push(entry);
          else if (dueDate && dueDate > today) groups.minedUpcoming.push(entry);
        } else if (list.role === 'done') {
          groups[card.completionActivity === 'verified' && card.completedAt && dateKey(card.completedAt) === today
            ? 'doneToday' : 'doneOther'].push(entry);
        } else if (card.dueComplete) groups.completedActive.push(entry);
        else if (list.role === 'meetings') groups.meetings.push(entry);
        else {
          outstanding++;
          const group = list.role === 'urgent' ? 'urgent' : dueDate === today ? 'today' :
            dueDate && dueDate > today ? 'upcoming' : ['appbuild', 'pgc'].includes(list.role) ? 'todo' : list.role;
          if (!Object.hasOwn(groups, group)) throw new Error('Trello returned an unrecognised task list.');
          groups[group].push(entry);
        }
      }
    }
    for (const key of ['minedToday', 'minedUpcoming']) {
      groups[key].sort((a, b) => Date.parse(a.due) - Date.parse(b.due) || a.position - b.position);
    }
    return { groups, outstanding };
  }

  function mount(host, { api, week, getWeek = () => week, getCsrf }) {
    configureCompletion(api, getCsrf);
    const storageKey = 'teacher-planner-trello-todo-sidebar';
    const widthKey = 'teacher-planner-trello-todo-width';
    function saved(key) {
      try { return localStorage.getItem(key); }
      catch { console.warn('Trello sidebar preference could not be read.'); return null; }
    }
    function remember(key, value) {
      try { localStorage.setItem(key, value); }
      catch { console.warn('Trello sidebar preference could not be saved.'); }
    }
    const aside = make('aside', '', { class: 'todo-sidebar', 'aria-label': 'Trello ToDo',
      'data-planner-navigation': '' });
    const show = make('button', 'Show Trello', { type: 'button', class: 'todo-show', 'aria-controls': 'todo-sidebar-panel',
      'aria-expanded': 'false', 'data-planner-navigation': '' });
    const panel = make('div', '', { id: 'todo-sidebar-panel', class: 'todo-panel' });
    const header = make('div', '', { class: 'todo-header' });
    const title = make('h2', 'Trello ToDo');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('class', 'todo-trello-icon');
    icon.setAttribute('aria-hidden', 'true');
    for (const [x, height] of [['4', '15'], ['13', '10']]) {
      const bar = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      bar.setAttribute('x', x); bar.setAttribute('y', '4'); bar.setAttribute('width', '7');
      bar.setAttribute('height', height); bar.setAttribute('rx', '1');
      icon.append(bar);
    }
    title.prepend(icon);
    const count = make('span', '', { class: 'todo-count' });
    const hide = make('button', 'Hide Trello', { type: 'button', 'aria-label': 'Hide Trello ToDo' });
    header.append(title, count, hide);
    const toolbar = make('div', '', { class: 'todo-toolbar' });
    const refresh = make('button', 'Refresh', { type: 'button' });
    const board = make('a', 'Open Trello board', { href: 'https://trello.com/b/QsFC8J3m/school-email-todo',
      target: '_blank', rel: 'noopener noreferrer' });
    toolbar.append(refresh, board);
    const size = make('label', 'Sidebar width ', { class: 'todo-width' });
    const slider = make('input', '', { type: 'range', min: '280', max: '520', step: '10', 'aria-label': 'Trello sidebar width' });
    const storedWidth = Number(saved(widthKey));
    slider.value = String(storedWidth >= 280 && storedWidth <= 520 ? storedWidth : 340);
    host.style.setProperty('--todo-width', slider.value + 'px');
    slider.addEventListener('input', () => {
      host.style.setProperty('--todo-width', slider.value + 'px');
      remember(widthKey, slider.value);
    });
    size.append(slider);
    const liveNote = make('p', 'Live Trello tasks — not a historical snapshot.', { class: 'todo-live-note' });
    const status = make('p', 'Connecting to Trello…', { role: 'status', 'aria-live': 'polite', class: 'todo-status' });
    const scroll = make('div', '', { class: 'todo-scroll' });
    const sections = make('div', '', { class: 'todo-sections' });
    const detail = make('section', '', { class: 'todo-detail', hidden: '', 'aria-label': 'Task and meeting details' });
    scroll.append(sections, detail);
    panel.append(header, toolbar, size, liveNote, status, scroll);
    aside.append(panel); host.append(show, aside);
    let open = saved(storageKey) !== 'closed', available = true, controlHost;
    function updateVisibility() {
      aside.hidden = !available || !open; show.hidden = !available || !controlHost && open;
      show.textContent = controlHost && open ? 'Hide Trello' : 'Show Trello';
      show.setAttribute('aria-expanded', String(available && open));
      host.classList.toggle('todo-open', available && open);
    }
    function setOpen(value) {
      open = value;
      updateVisibility();
      remember(storageKey, value ? 'open' : 'closed');
    }
    updateVisibility();
    show.addEventListener('click', () => { setOpen(controlHost ? !open : true); if (!controlHost) hide.focus(); });
    hide.addEventListener('click', () => { setOpen(false); show.focus(); });
    let disposed = false;
    const expanded = new Map([['urgent', true], ['today', true]]);
    function render(data) {
      const today = dateKey(Date.now());
      const { groups, outstanding } = groupCards(data?.lists || [], today);
      const meetings = meetingViews(groups, today);
      const hasMeetings = data?.lists.some(list => list.role === 'meetings');
      const hasMined = data?.lists.some(list => list.role === 'mined');
      count.textContent = data ? outstanding + ' outstanding · ' +
        (hasMeetings ? meetings.upcoming.length : '?') + ' upcoming meetings' : 'Trello unavailable';
      sections.replaceChildren();
      const specs = [
        ['urgent', 'URGENT'], ['today', 'DUE TODAY'], ['meetings', 'MEETINGS'],
        ['upcoming', 'UPCOMING DEADLINES'],
        ['todo', 'TO DO'], ['doing', 'DOING'], ['waiting', 'WAITING / FOLLOW-UP'],
        ['doneToday', 'DONE TODAY'], ['doneOther', 'CURRENTLY IN DONE — OTHER / UNVERIFIED'],
        ['completedActive', 'MARKED COMPLETE IN ACTIVE LISTS']
      ];
      for (const [key, name] of specs) {
        if (key === 'doing' && !data?.lists.some(list => list.role === 'doing')) continue;
        if (['doneOther', 'completedActive'].includes(key) && !groups[key].length) continue;
        const box = make('details', '', { class: 'todo-group' });
        box.open = expanded.get(key) === true;
        box.addEventListener('toggle', () => expanded.set(key, box.open));
        const cards = key === 'today' ? todayTasks(groups, today) : groups[key];
        const eventItems = key === 'today' ? meetings.today : key === 'meetings' ? meetings.all : [];
        const alerts = key === 'today' ? groups.minedToday : key === 'upcoming' ? groups.minedUpcoming : [];
        const size = key === 'meetings' ? eventItems.length : cards.length + eventItems.length + alerts.length;
        const partial = key === 'today' && (!hasMeetings || !hasMined) || key === 'upcoming' && !hasMined;
        const sizeLabel = !data || key === 'meetings' && !hasMeetings ? '?' :
          partial ? size + '+?' : size;
        box.append(make('summary', name + ' (' + sizeLabel + ')'));
        if (key === 'today') box.append(make('p', (data ? cards.length : '?') + ' tasks · ' +
          (hasMeetings ? eventItems.length : '?') + ' meetings' +
          ' · ' + (hasMined ? alerts.length : '?') + ' MINED alerts' +
          (data && !hasMeetings ? ' (Trello meeting list unavailable)' : '')));
        const list = make('ul', '', { class: 'todo-cards' });
        if (key !== 'meetings') for (const card of cards) list.append(key === 'today' && card.role === 'urgent'
          ? urgentReference(card, detail) : cardNode(card, today, detail));
        for (const meeting of eventItems) list.append(meetingNode(meeting, today, detail));
        if (!list.childNodes.length && !data) box.append(make('p', 'Trello data unavailable.'));
        else if (!list.childNodes.length && !alerts.length && (key !== 'meetings' || hasMeetings)) box.append(make('p', key === 'doneToday'
          ? 'No completion verified today.' : key === 'meetings' ? 'No meetings in this section.' : 'No tasks in this section.'));
        else if (list.childNodes.length) box.append(list);
        if (key === 'meetings' && data && !hasMeetings) box.append(make('p', 'MEETINGS / APPOINTMENTS list unavailable in Trello.'));
        if (key === 'today' || key === 'upcoming') appendMinedAlerts(box, alerts, hasMined);
        sections.append(box);
      }
      detail.hidden = true;
      const selectedWeek = getWeek();
      liveNote.textContent = 'Live Trello tasks — not a historical snapshot. Dates use today in Pacific/Auckland, not the selected teaching date. Urgent tasks due today are referenced in both sections.' +
        (selectedWeek && selectedWeek !== (() => { const d = new Date(today + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7); return d.toISOString().slice(0, 10); })()
          ? ' The selected week is different from the current week.' : '');
    }
    const load = () => refreshData(api);
    ensureData(api);
    const unsubscribe = subscribe(current => {
      if (disposed || !aside.isConnected) return;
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
            writeConnectionMessage(current.data) : 'Connecting to Trello…';
      }
      if (current.data || !current.loading) render(current.data);
    });
    refresh.addEventListener('click', () => { state.actionError = ''; load(); });
    const onVisible = () => {
      if (!aside.isConnected) { dispose(); return; }
      if (available && !document.hidden) load();
    };
    function dispose() { disposed = true; unsubscribe(); document.removeEventListener('visibilitychange', onVisible); }
    dispose.setAvailable = value => {
      available = value;
      updateVisibility();
      if (available) render(state.data);
    };
    dispose.setControlHost = target => {
      controlHost = target;
      show.classList.toggle('todo-session-toggle', Boolean(target));
      (target || host).append(show);
      updateVisibility();
    };
    document.addEventListener('visibilitychange', onVisible);
    return dispose;
  }
  const api = { mount, groupCards, todayTasks, meetingMetadata, meetingViews, meetingNode, minedStatus, appendMinedAlerts, dateKey, dateLabel, writeConnectionMessage, make, cardNode, urgentReference, showDetail, showMeetingDetail, subscribe, refreshData, ensureData, configureCompletion, completeCard, clearActionError };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.plannerTodoTrello = api;
})(globalThis);
