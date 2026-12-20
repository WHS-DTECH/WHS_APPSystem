'use strict';

window.formatInternationalCalendarRange = (start, end) => {
  const format = value => {
    if (/(?:Z|[+-]\d\d:\d\d)$/i.test(value)) {
      return new Intl.DateTimeFormat('en-NZ', {
        timeZone: 'Pacific/Auckland', day: '2-digit', month: '2-digit', year: 'numeric',
        hour: 'numeric', minute: '2-digit'
      }).format(new Date(value));
    }
    const date = `${value.slice(8, 10)}/${value.slice(5, 7)}/${value.slice(0, 4)}`;
    return value.length > 10 ? `${date}, ${value.slice(11, 16)}` : date;
  };
  const first = format(start);
  return end && end !== start ? `${first} - ${format(end)}` : first;
};

window.createInternationalSharedCalendar = ({ url, authorization, staff = false, targetList, filter }) => {
  const host = document.getElementById('shared-calendar');
  if (!host) return { refresh() {}, clear() {} };
  let month = new Date();
  let selected = null;
  let version = 0;
  let entries = [];
  let openNewEvent = null;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const list = targetList || document.createElement('div');
  if (!targetList) list.className = 'international-shared-events';
  const calendar = document.createElement('section');
  calendar.className = 'international-combined-calendar';
  const toolbar = document.createElement('div');
  toolbar.className = 'international-combined-toolbar';
  const previous = document.createElement('button');
  previous.type = 'button';
  previous.textContent = '‹';
  previous.setAttribute('aria-label', 'Previous month');
  const heading = document.createElement('h2');
  const next = document.createElement('button');
  next.type = 'button';
  next.textContent = '›';
  next.setAttribute('aria-label', 'Next month');
  toolbar.append(previous, heading, next);
  const weekdays = document.createElement('div');
  weekdays.className = 'international-combined-weekdays';
  for (const day of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) {
    const label = document.createElement('span');
    label.textContent = day;
    weekdays.append(label);
  }
  const days = document.createElement('div');
  days.className = 'international-combined-days';
  const clearSelection = document.createElement('button');
  clearSelection.type = 'button';
  clearSelection.textContent = 'Show all events this month';
  clearSelection.hidden = true;
  const legend = document.createElement('p');
  legend.className = 'international-combined-legend';
  legend.textContent = 'Green: KAMAR  ·  Blue: International and shared events. Select a day for details below.';
  calendar.append(toolbar, weekdays, days, clearSelection, legend);
  host.append(status, calendar);
  if (!targetList) host.append(list);

  const iso = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  function updateView() {
    if (host.hidden) return;
    const first = iso(new Date(month.getFullYear(), month.getMonth(), 1));
    const last = iso(new Date(month.getFullYear(), month.getMonth() + 1, 0));
    const allArticles = [...list.querySelectorAll('article')];
    const articles = allArticles.filter(article => !filter || filter.value === 'all' ||
      (article.dataset.calendarType || 'international') === filter.value);
    for (const article of allArticles) {
      const { start, end } = article.dataset;
      article.hidden = !articles.includes(article) || !start || !end || start > last || end < first ||
        Boolean(selected && (start > selected || end < selected));
    }
    heading.textContent = month.toLocaleDateString('en-NZ', { month: 'long', year: 'numeric' });
    days.replaceChildren();
    const offset = (new Date(month.getFullYear(), month.getMonth(), 1).getDay() + 6) % 7;
    for (let i = 0; i < offset; i++) days.append(document.createElement('span'));
    for (let day = 1; day <= new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate(); day++) {
      const date = iso(new Date(month.getFullYear(), month.getMonth(), day));
      const matches = articles.filter(article => article.dataset.start <= date && article.dataset.end >= date);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'international-combined-day';
      button.setAttribute('aria-label', `${date}${matches.length ? `, ${matches.length} event${matches.length === 1 ? '' : 's'}` : ', no events'}`);
      button.setAttribute('aria-pressed', String(date === selected));
      const number = document.createElement('span');
      number.className = 'international-combined-date';
      number.textContent = String(day);
      button.append(number);
      for (const article of matches.slice(0, 3)) {
        const title = article.querySelector('h2, h3');
        if (!title) continue;
        const label = document.createElement('span');
        label.className = article.dataset.internationalSource === 'KAMAR' ? 'international-event-kamar' : 'international-event-other';
        label.textContent = title.textContent;
        button.append(label);
      }
      if (matches.length > 3) {
        const more = document.createElement('span');
        more.className = 'international-event-more';
        more.textContent = `+${matches.length - 3} more`;
        button.append(more);
      }
      button.addEventListener('click', () => { selected = date; updateView(); });
      days.append(button);
    }
    clearSelection.hidden = !selected;
  }
  function changeMonth(amount) {
    month = new Date(month.getFullYear(), month.getMonth() + amount, 1);
    selected = null;
    refresh();
  }
  previous.addEventListener('click', () => changeMonth(-1));
  next.addEventListener('click', () => changeMonth(1));
  clearSelection.addEventListener('click', () => { selected = null; updateView(); });
  if (filter) filter.addEventListener('change', updateView);
  if (targetList) new MutationObserver(updateView).observe(list, { childList: true });

  function localDay(value, exclusive, allDay) {
    if (allDay || !/(?:Z|[+-]\d\d:\d\d)$/i.test(value)) {
      const day = value.slice(0, 10);
      if (!exclusive || (!allDay && !/T00:00(?::00(?:\.0+)?)?$/.test(value))) return day;
      const date = new Date(`${day}T00:00:00Z`);
      date.setUTCDate(date.getUTCDate() - 1);
      return date.toISOString().slice(0, 10);
    }
    const time = new Date(value).getTime() - (exclusive ? 1 : 0);
    const parts = new Intl.DateTimeFormat('en-NZ', {
      timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date(time));
    const get = type => parts.find(part => part.type === type).value;
    return `${get('year')}-${get('month')}-${get('day')}`;
  }
  function display() {
    for (const article of list.querySelectorAll('article[data-international-shared]')) article.remove();
    for (const event of entries) {
      const start = localDay(event.start, false, event.allDay);
      const end = localDay(event.end, true, event.allDay);
      const article = document.createElement('article');
      article.dataset.internationalShared = 'true';
      article.dataset.internationalSource = event.source;
      article.dataset.calendarType = event.calendarType;
      article.dataset.start = start;
      article.dataset.end = end;
      const title = document.createElement('h3');
      const date = document.createElement('p');
      const description = document.createElement('pre');
      title.textContent = event.title;
      date.textContent = event.allDay
        ? window.formatInternationalCalendarRange(start, end)
        : window.formatInternationalCalendarRange(event.start, event.end);
      description.textContent = [event.location, event.description].filter(Boolean).join('\n');
      article.append(date, title, description);
      list.append(article);
    }
    if (targetList) {
      const articles = [...list.querySelectorAll('article')];
      articles.sort((a, b) => (a.dataset.start || '').localeCompare(b.dataset.start || ''));
      for (const article of articles) list.append(article);
    }
    updateView();
  }
  async function request(target, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (authorization) headers.Authorization = `Bearer ${await authorization()}`;
    const response = await fetch(target, { credentials: authorization ? 'omit' : 'same-origin', cache: 'no-store', ...options, headers });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The shared calendar could not be loaded.');
    return data;
  }
  if (staff) {
    const tools = document.createElement('details');
    const label = document.createElement('summary');
    label.textContent = 'Shared calendar settings and new event';
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    const settings = document.createElement('div');
    settings.className = 'international-calendar-settings';
    const loadSettings = document.createElement('button');
    loadSettings.type = 'button';
    loadSettings.textContent = 'Manage shared calendars';
    const eventForm = document.createElement('form');
    eventForm.className = 'international-calendar-form';
    const fields = {};
    const labels = {};
    const allDayLabel = document.createElement('label');
    allDayLabel.className = 'international-calendar-choice';
    const allDay = document.createElement('input');
    allDay.type = 'checkbox';
    allDayLabel.append(allDay, document.createTextNode('All-day event'));
    eventForm.append(allDayLabel);
    for (const [name, text, type] of [
      ['title', 'Event title', 'text'], ['start', 'Start (your local time)', 'datetime-local'],
      ['end', 'End (your local time)', 'datetime-local'], ['location', 'Location', 'text'],
      ['description', 'Description', 'text']
    ]) {
      const label = document.createElement('label');
      label.textContent = text;
      labels[name] = label;
      const input = document.createElement('input');
      input.type = type;
      input.required = ['title', 'start', 'end'].includes(name);
      input.maxLength = name === 'title' ? 200 : name === 'description' ? 10000 : 500;
      fields[name] = input;
      label.append(input);
      eventForm.append(label);
    }
    allDay.addEventListener('change', () => {
      fields.start.type = allDay.checked ? 'date' : 'datetime-local';
      fields.end.type = allDay.checked ? 'date' : 'datetime-local';
      labels.start.firstChild.textContent = allDay.checked ? 'Start date' : 'Start (your local time)';
      labels.end.firstChild.textContent = allDay.checked ? 'Last day (inclusive)' : 'End (your local time)';
    });
    openNewEvent = () => {
      tools.open = true;
      fields.title.focus();
    };
    const create = document.createElement('button');
    create.type = 'submit';
    create.textContent = 'Add event to International Google Calendar';
    eventForm.append(create);
    eventForm.addEventListener('submit', async event => {
      event.preventDefault();
      create.disabled = true;
      try {
        const start = new Date(fields.start.value);
        const end = new Date(fields.end.value);
        if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) ||
            (allDay.checked ? end < start : end <= start)) {
          throw new Error('Choose a valid start and end time.');
        }
        await request('/international-school/calendar/events', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: fields.title.value, allDay: allDay.checked,
            start: allDay.checked ? fields.start.value : start.toISOString(),
            end: allDay.checked ? fields.end.value : end.toISOString(),
            location: fields.location.value, description: fields.description.value })
        });
        eventForm.reset();
        fields.start.type = 'datetime-local';
        fields.end.type = 'datetime-local';
        labels.start.firstChild.textContent = 'Start (your local time)';
        labels.end.firstChild.textContent = 'End (your local time)';
        message.textContent = 'Event added to the shared International calendar.';
        await refresh();
      } catch (error) {
        message.textContent = `${error.message || 'The event could not be added.'} Check Google Calendar before retrying.`;
      }
      finally { create.disabled = false; }
    });
    loadSettings.addEventListener('click', async () => {
      settings.replaceChildren();
      try {
        const data = await request('/international-school/calendar/settings');
        const connect = document.createElement('button');
        connect.type = 'button';
        connect.textContent = data.connected ? 'Reconnect WHS Technology' : 'Connect WHS Technology';
        connect.addEventListener('click', async () => {
          connect.disabled = true;
          try {
            const result = await request('/international-school/calendar/connect', {
              method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}'
            });
            const auth = new URL(result.url);
            if (auth.origin !== 'https://accounts.google.com') throw new Error('Invalid Google connection URL.');
            window.location.assign(auth.href);
          } catch (error) { message.textContent = error.message; connect.disabled = false; }
        });
        settings.append(connect);
        if (!data.connected) return;
        if (!Array.isArray(data.calendars) || !Array.isArray(data.selected)) throw new Error('The calendar settings are invalid.');
        const form = document.createElement('form');
        form.className = 'international-calendar-form';
        const note = document.createElement('p');
        note.textContent = 'Select only calendars suitable for students and linked parents. KAMAR is already included separately; do not select its Google subscription.';
        form.append(note);
        const checks = [];
        for (const calendar of data.calendars) {
          const label = document.createElement('label');
          label.className = 'international-calendar-choice';
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.value = calendar.id;
          input.checked = data.selected.includes(calendar.id);
          label.append(input, document.createTextNode(calendar.summary));
          checks.push(input);
          form.append(label);
        }
        const writableLabel = document.createElement('label');
        writableLabel.textContent = 'Calendar for new International events';
        const writable = document.createElement('select');
        const none = document.createElement('option');
        none.value = '';
        none.textContent = 'None';
        writable.append(none);
        for (const calendar of data.calendars.filter(item => ['owner', 'writer'].includes(item.accessRole))) {
          const option = document.createElement('option');
          option.value = calendar.id;
          option.textContent = calendar.summary;
          option.selected = calendar.id === data.writable;
          writable.append(option);
        }
        writableLabel.append(writable);
        const save = document.createElement('button');
        save.type = 'submit';
        save.textContent = 'Confirm shared calendars';
        form.append(writableLabel, save);
        form.addEventListener('submit', async event => {
          event.preventDefault();
          if (!window.confirm('Confirm that the selected calendars are suitable for students and linked parents?')) return;
          save.disabled = true;
          try {
            await request('/international-school/calendar/settings', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ selected: checks.filter(item => item.checked).map(item => item.value),
                writable: writable.value || null, confirmed: true })
            });
            message.textContent = 'Shared calendar selection saved.';
            await refresh();
          } catch (error) { message.textContent = error.message; }
          finally { save.disabled = false; }
        });
        settings.append(form);
      } catch (error) { message.textContent = error.message || 'Calendar settings could not be loaded.'; }
    });
    tools.append(label, message, loadSettings, settings, eventForm);
    host.insertBefore(tools, status);
  }
  async function refresh() {
    const target = typeof url === 'function' ? url() : url;
    if (!target || host.hidden) return;
    const current = ++version;
    entries = [];
    display();
    status.textContent = 'Loading shared calendar events...';
    try {
      const data = await request(`${target}?year=${month.getFullYear()}&month=${month.getMonth() + 1}`);
      if (!Array.isArray(data.events) || !Array.isArray(data.calendars) || data.events.some(event =>
        !event || typeof event.title !== 'string' || typeof event.start !== 'string' ||
        typeof event.end !== 'string' || typeof event.source !== 'string' ||
        !['kamar', 'international', 'shared'].includes(event.calendarType))) throw new Error('The calendar response is invalid.');
      if (current !== version) return;
      entries = data.events.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
      display();
      status.textContent = entries.length ? 'Shared events loaded.' : 'No shared events this month.';
    } catch (error) {
      if (current !== version) return;
      entries = [];
      display();
      status.textContent = error.message || 'The shared calendar could not be loaded.';
    }
  }
  function clear() {
    version++;
    entries = [];
    for (const article of list.querySelectorAll('article[data-international-shared]')) article.remove();
    status.textContent = '';
  }
  return { refresh, clear, render: display, openNewEvent };
};
