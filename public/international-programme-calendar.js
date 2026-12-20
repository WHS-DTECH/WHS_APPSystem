'use strict';

(() => {
  const host = document.getElementById('programme-review');
  if (!host) return;
  const status = document.getElementById('programme-status');
  const list = document.getElementById('programme-events');
  const refresh = document.getElementById('programme-refresh');
  let version = 0;

  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The programme could not be loaded.');
    return data;
  }
  function element(tag, text) {
    const item = document.createElement(tag);
    if (text) item.textContent = text;
    return item;
  }
  function field(form, labelText, type, value, maxLength) {
    const label = element('label', labelText);
    const input = element('input');
    input.type = type;
    input.value = value || '';
    input.required = true;
    if (maxLength) input.maxLength = maxLength;
    label.append(input);
    form.append(label);
    return input;
  }
  async function load() {
    if (host.hidden) return;
    const current = ++version;
    status.textContent = 'Loading programme...';
    try {
      const data = await request('/international-school/calendar/programme');
      if (!Array.isArray(data.items) || !Array.isArray(data.events)) throw new Error('The programme response is invalid.');
      if (current !== version) return;
      list.replaceChildren();
      const counts = new Map();
      for (const item of data.items) counts.set(item.fingerprint, (counts.get(item.fingerprint) || 0) + 1);
      for (const saved of data.events.filter(item => item.state === 'pending' &&
        !data.items.some(candidate => candidate.fingerprint === item.source_fingerprint))) {
        const article = element('article');
        article.append(element('strong', 'Previous approval needs attention'),
          element('p', `The source for "${saved.title}" changed during approval. Check Google Calendar before making further changes.`));
        list.append(article);
      }
      for (const saved of data.events.filter(item => item.state === 'published' &&
        !data.items.some(candidate => candidate.fingerprint === item.source_fingerprint))) {
        const article = element('article');
        article.append(element('strong', 'Source changed or missing'),
          element('p', `Published: ${saved.title} (${saved.start_date})`),
          element('p', `Previously reviewed: ${saved.source_activity}`));
        const remove = element('button', 'Remove linked calendar event');
        remove.type = 'button';
        remove.addEventListener('click', async () => {
          if (!window.confirm(`Remove "${saved.title}" from the International calendar?`)) return;
          remove.disabled = true;
          try {
            await request('/international-school/calendar/programme/remove', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ id: saved.id, confirmed: true })
            });
            window.dispatchEvent(new Event('programme-calendar-changed'));
            await load();
          } catch (error) { status.textContent = error.message; }
          finally { remove.disabled = false; }
        });
        article.append(remove);
        list.append(article);
      }
      for (const item of data.items) {
        const saved = data.events.find(event => event.source_fingerprint === item.fingerprint);
        const article = element('article');
        article.append(element('strong', item.dateText || 'Date needs checking'),
          element('p', [item.session, item.activity].filter(Boolean).join(' - ')));
        if (counts.get(item.fingerprint) > 1) {
          article.append(element('p', 'Identical source entries require manual review in Google Calendar.'));
        } else if (saved?.state === 'published') {
          article.append(element('p', `Published: ${saved.title}`));
        } else {
          const form = element('form');
          const title = field(form, 'Public event title', 'text', saved?.title ?? item.activity, 200);
          const titleWarning = element('p');
          titleWarning.setAttribute('role', 'status');
          const updateTitleWarning = () => {
            titleWarning.textContent = title.value.length > 200 ? 'Shorten the title to 200 characters before approving.' : '';
          };
          title.addEventListener('input', updateTitleWarning);
          updateTitleWarning();
          form.append(titleWarning);
          const start = field(form, 'First day', 'date', saved?.start_date || item.date);
          const end = field(form, 'Last day (inclusive)', 'date', saved?.end_date || item.date);
          if (saved?.state === 'pending') article.append(element('p', 'A previous approval needs retrying with the same details.'));
          form.append(element('p', 'Review the title and remove private notes. This creates an all-day event visible to students and linked parents.'));
          const submit = element('button', saved ? 'Retry approval' : 'Approve and add to calendar');
          submit.type = 'submit';
          form.append(submit);
          form.addEventListener('submit', async event => {
            event.preventDefault();
            if (title.value.length > 200) {
              updateTitleWarning();
              title.focus();
              return;
            }
            if (!window.confirm(`Publish "${title.value}" to the International calendar?`)) return;
            submit.disabled = true;
            try {
              await request('/international-school/calendar/programme', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ row: item.row, fingerprint: item.fingerprint, title: title.value,
                  start: start.value, end: end.value, confirmed: true })
              });
              window.dispatchEvent(new Event('programme-calendar-changed'));
              await load();
            } catch (error) { status.textContent = `${error.message} Check the calendar before retrying.`; }
            finally { submit.disabled = false; }
          });
          article.append(form);
        }
        list.append(article);
      }
      status.textContent = 'Review the source carefully. Crossed-out formatting is not imported.';
    } catch (error) {
      if (current === version) {
        list.replaceChildren();
        status.textContent = error.message || 'The programme could not be loaded.';
      }
    }
  }
  refresh.addEventListener('click', load);
  window.loadInternationalProgramme = load;
})();
