'use strict';

(() => {
  const form = document.getElementById('content-form');
  const contentLabel = form.dataset?.live === 'true' ? 'live' : 'test';
  const kind = document.getElementById('content-kind');
  const language = document.getElementById('content-language');
  const status = document.getElementById('content-status');
  const list = document.getElementById('content-list');
  const button = form.querySelector('button');
  const editor = document.getElementById('content-editor');
  const editorModal = document.getElementById('content-editor-modal');
  const addContent = document.getElementById('add-content');
  const translationTools = Boolean(document.getElementById('translation-tools-enabled'));
  if (window.internationalLanguage) {
    try { window.internationalLanguage.apply(language); }
    catch (error) { console.warn('[international] Could not load language preference.', error); }
  }
  let current = null;
  let editing = null;
  const sharedHost = document.getElementById('shared-calendar');
  const programmeHost = document.getElementById('programme-review');
  const calendarFilterControl = document.getElementById('calendar-filter-control');
  const sharedCalendar = sharedHost && window.createInternationalSharedCalendar
    ? window.createInternationalSharedCalendar({ url: '/international-school/calendar/events', staff: true,
      targetList: list, filter: document.getElementById('calendar-filter') }) : null;
  if (programmeHost) {
    window.addEventListener('programme-calendar-changed', () => { if (sharedCalendar) sharedCalendar.refresh(); });
  }

  function resetEditor() {
    editing = null;
    if (!editor) return;
    editor.reset();
    document.getElementById('editor-title').textContent = `Add ${contentLabel} content`;
    document.getElementById('event-dates').hidden = !current || current.kind !== 'calendar';
    document.getElementById('entry-start').required = Boolean(current && current.kind === 'calendar');
  }
  function control(label, onClick) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', onClick);
    return element;
  }
  async function change(action, values = {}) {
    if (!current || current.kind !== kind.value) {
      status.textContent = 'Load the selected content before making changes.';
      return;
    }
    if (action.startsWith('translation-') &&
        (current.language !== language.value || values.language !== current.language)) {
      status.textContent = 'Load the selected language before reviewing a translation.';
      return;
    }
    if (!window.confirm(`Confirm ${action} for ${contentLabel} ${current.kind} content?`)) return;
    const selected = current;
    current = null;
    button.disabled = true;
    kind.disabled = true;
    language.disabled = true;
    list.replaceChildren();
    status.textContent = `Saving ${contentLabel} content...`;
    try {
      const response = await fetch(`/international-school/content/${encodeURIComponent(selected.kind)}`, {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, action, revision: selected.revision, confirmed: true })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Content could not be changed.');
      if (data.changed !== true) throw new Error('The content change response is invalid.');
      resetEditor();
      if (editorModal) editorModal.hidden = true;
      await load();
    } catch (error) {
      status.textContent = `${error.message || 'Content could not be changed.'} Load the content again.`;
    } finally {
      button.disabled = false;
      kind.disabled = false;
      language.disabled = false;
    }
  }
  async function load() {
    const selectedKind = kind.value;
    if (sharedHost) sharedHost.hidden = selectedKind !== 'calendar';
    if (calendarFilterControl) calendarFilterControl.hidden = selectedKind !== 'calendar';
    if (programmeHost) {
      programmeHost.hidden = selectedKind !== 'calendar';
      if (selectedKind === 'calendar' && window.loadInternationalProgramme) window.loadInternationalProgramme();
    }
    if (sharedCalendar && selectedKind !== 'calendar') sharedCalendar.clear();
    else if (sharedCalendar) sharedCalendar.refresh();
    else if (sharedHost && selectedKind === 'calendar') sharedHost.textContent = 'Shared calendar could not be loaded. Reload the page.';
    const selectedLanguage = language.value;
    const heading = document.getElementById('content-heading');
    if (heading) heading.textContent = selectedKind === 'calendar' ? 'Event Calendar' : selectedKind === 'activities' ? 'Activities' : 'Information';
    if (addContent) {
      addContent.disabled = true;
      addContent.textContent = selectedKind === 'calendar' ? 'Add Event' : selectedKind === 'activities' ? 'Add Activity' : 'Add Section';
    }
    current = null;
    resetEditor();
    button.disabled = true;
    kind.disabled = true;
    language.disabled = true;
    list.replaceChildren();
    status.textContent = `Loading ${contentLabel} content...`;
    try {
      const response = await fetch(`/international-school/content/${encodeURIComponent(selectedKind)}`, {
        credentials: 'same-origin', cache: 'no-store'
      });
      if (response.status === 401) throw new Error('Your school session has ended. Sign in again.');
      if (response.status === 403) throw new Error('Your school account cannot review International content.');
      if (!response.ok) throw new Error(`${contentLabel === 'live' ? 'Live' : 'Test'} content is temporarily unavailable. Please try again.`);
      const data = await response.json();
      if (!Array.isArray(data.entries) || !/^[0-9a-f]{64}$/.test(data.revision)) {
        throw new Error('The content response is invalid.');
      }
      const fragment = document.createDocumentFragment();
      for (const [index, entry] of data.entries.entries()) {
        if (!entry || typeof entry.id !== 'string' || typeof entry.title !== 'string' ||
            typeof entry.text !== 'string' || typeof entry.translationsStale !== 'boolean' ||
            !entry.translations || typeof entry.translations !== 'object' || Array.isArray(entry.translations)) {
          throw new Error('The content response is invalid.');
        }
        const translation = selectedLanguage === 'en' ? null : entry.translations[selectedLanguage];
        const reviewed = Array.isArray(entry.reviewedLanguages) && entry.reviewedLanguages.includes(selectedLanguage);
        const display = translation || entry;
        if (typeof display.title !== 'string' || typeof display.text !== 'string' ||
            (translation && typeof translation.incomplete !== 'boolean')) {
          throw new Error('The content response is invalid.');
        }
        const article = document.createElement('article');
        const heading = document.createElement('h2');
        const text = document.createElement('pre');
        heading.textContent = display.title;
        window.renderInternationalContentText(text, display.text);
        if (selectedKind === 'calendar') {
          if (typeof entry.start !== 'string' || (entry.end !== null && typeof entry.end !== 'string')) {
            throw new Error('The content response is invalid.');
          }
          const date = document.createElement('p');
          article.dataset.start = entry.start.slice(0, 10);
          article.dataset.end = (entry.end || entry.start).slice(0, 10);
          date.textContent = sharedCalendar ? window.formatInternationalCalendarRange(entry.start, entry.end) :
            entry.end ? `${entry.start} - ${entry.end}` : entry.start;
          article.append(date);
        }
        article.append(heading);
        if (selectedLanguage !== 'en' && (!translation || translation.incomplete || (entry.translationsStale && !reviewed))) {
          const note = document.createElement('p');
          note.textContent = entry.translationsStale
            ? 'The saved translations are stale and must be reviewed.'
            : 'A saved translation is missing or incomplete; English is shown where needed.';
          article.append(note);
        }
        article.append(text);
        if (translationTools && selectedLanguage !== 'en') {
          if (!entry.translationDrafts || typeof entry.translationDrafts !== 'object' ||
              Array.isArray(entry.translationDrafts) || !Array.isArray(entry.reviewedLanguages)) {
            throw new Error('The translation review response is invalid.');
          }
          const draft = entry.translationDrafts[selectedLanguage];
          if (draft && (typeof draft.title !== 'string' || typeof draft.text !== 'string' ||
              typeof draft.stale !== 'boolean')) {
            throw new Error('The translation review response is invalid.');
          }
          const source = document.createElement('p');
          source.textContent = `English title: ${entry.title}`;
          const sourceText = document.createElement('pre');
          sourceText.textContent = entry.text;
          const reviewStatus = document.createElement('p');
          reviewStatus.textContent = reviewed ? 'The saved translation was reviewed for this English content.'
            : 'The saved translation has not been reviewed for this English content.';
          if (draft?.stale) reviewStatus.textContent += ' The draft is stale; update it against the English content before approval.';
          const titleLabel = document.createElement('label');
          titleLabel.textContent = 'Translation draft title';
          const draftTitle = document.createElement('input');
          draftTitle.type = 'text';
          draftTitle.maxLength = 200;
          draftTitle.value = draft ? draft.title : '';
          titleLabel.append(draftTitle);
          const textLabel = document.createElement('label');
          textLabel.textContent = 'Translation draft content';
          const draftText = document.createElement('textarea');
          draftText.maxLength = 10000;
          draftText.value = draft ? draft.text : '';
          textLabel.append(draftText);
          article.append(source, sourceText, reviewStatus, titleLabel, textLabel,
            control('Save translation draft', () => change('translation-draft', {
              id: entry.id, language: selectedLanguage, title: draftTitle.value, text: draftText.value
            })));
          if (draft && !draft.stale) {
            article.append(control('Approve saved draft', () => {
              if (draftTitle.value !== draft.title || draftText.value !== draft.text) {
                status.textContent = 'Save your changes to the draft before approving it.';
                return;
              }
              return change('translation-approve', { id: entry.id, language: selectedLanguage });
            }));
          }
        }
        if (editor) {
          const actions = document.createElement('div');
          actions.className = 'international-content-actions';
          actions.append(control('Edit', () => {
            editing = entry.id;
            document.getElementById('editor-title').textContent = `Edit ${contentLabel} content`;
            document.getElementById('entry-title').value = entry.title;
            document.getElementById('entry-text').value = entry.text;
            if (selectedKind === 'calendar') {
              document.getElementById('entry-start').value = entry.start;
              document.getElementById('entry-end').value = entry.end || '';
            }
            if (editorModal) editorModal.hidden = false;
          }));
          actions.append(control('Delete', () => change('delete', { id: entry.id })));
          if (selectedKind !== 'calendar') {
            const up = control('Move up', () => change('up', { id: entry.id }));
            const down = control('Move down', () => change('down', { id: entry.id }));
            up.disabled = index === 0;
            down.disabled = index === data.entries.length - 1;
            actions.append(up, down);
          }
          article.append(actions);
        }
        fragment.append(article);
      }
      list.append(fragment);
      if (sharedCalendar && selectedKind === 'calendar') sharedCalendar.render();
      current = { kind: selectedKind, language: selectedLanguage, revision: data.revision };
      resetEditor();
      if (addContent) addContent.disabled = false;
      status.textContent = data.entries.length ? `Loaded ${data.entries.length} ${contentLabel} item(s).` :
        sharedCalendar && selectedKind === 'calendar' ? 'No existing International events.' : `No ${contentLabel} content is available.`;
    } catch (error) {
      status.textContent = error.message || `${contentLabel === 'live' ? 'Live' : 'Test'} content could not be loaded.`;
    } finally {
      button.disabled = false;
      kind.disabled = false;
      language.disabled = false;
    }
  }
  status.textContent = `Load ${contentLabel} content when ready.`;
  form.addEventListener('submit', (event) => { event.preventDefault(); return load(); });
  if (form.dataset?.autoLoad === 'true') load();
  if (editor) {
    if (addContent && editorModal) {
      addContent.addEventListener('click', () => {
        if (!current) return;
        if (current.kind === 'calendar' && sharedCalendar) sharedCalendar.openNewEvent();
        else { resetEditor(); editorModal.hidden = false; }
      });
      editorModal.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { resetEditor(); editorModal.hidden = true; }
      });
    }
    document.getElementById('cancel-edit').addEventListener('click', () => {
      resetEditor();
      if (editorModal) editorModal.hidden = true;
    });
    editor.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!editor.reportValidity()) return;
      const values = {
        title: document.getElementById('entry-title').value,
        text: document.getElementById('entry-text').value
      };
      if (editing) values.id = editing;
      if (current && current.kind === 'calendar') {
        values.start = document.getElementById('entry-start').value;
        values.end = document.getElementById('entry-end').value;
      }
      return change(editing ? 'edit' : 'add', values);
    });
  }
})();
