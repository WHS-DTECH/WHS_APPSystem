'use strict';

(() => {
  const form = document.getElementById('content-form');
  const kind = document.getElementById('content-kind');
  const language = document.getElementById('content-language');
  const status = document.getElementById('content-status');
  const list = document.getElementById('content-list');
  const button = form.querySelector('button');
  status.textContent = 'Load test content when ready.';
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const selectedKind = kind.value;
    const selectedLanguage = language.value;
    button.disabled = true;
    kind.disabled = true;
    language.disabled = true;
    list.replaceChildren();
    status.textContent = 'Loading test content...';
    try {
      const response = await fetch(`/international-school/content/${encodeURIComponent(selectedKind)}`, {
        credentials: 'same-origin', cache: 'no-store'
      });
      if (response.status === 401) throw new Error('Your school session has ended. Sign in again.');
      if (response.status === 403) throw new Error('Your school account cannot review International content.');
      if (!response.ok) throw new Error('Test content is temporarily unavailable. Please try again.');
      const data = await response.json();
      if (!Array.isArray(data.entries)) throw new Error('The test content response is invalid.');
      const fragment = document.createDocumentFragment();
      for (const entry of data.entries) {
        if (!entry || typeof entry.title !== 'string' || typeof entry.text !== 'string' ||
            !entry.translations || typeof entry.translations !== 'object' || Array.isArray(entry.translations)) {
          throw new Error('The test content response is invalid.');
        }
        const translation = selectedLanguage === 'en' ? null : entry.translations[selectedLanguage];
        const display = translation || entry;
        if (typeof display.title !== 'string' || typeof display.text !== 'string') {
          throw new Error('The test content response is invalid.');
        }
        const article = document.createElement('article');
        const heading = document.createElement('h2');
        const text = document.createElement('pre');
        heading.textContent = display.title;
        text.textContent = display.text;
        article.append(heading);
        if (selectedKind === 'calendar') {
          if (typeof entry.start !== 'string' || (entry.end !== null && typeof entry.end !== 'string')) {
            throw new Error('The test content response is invalid.');
          }
          const date = document.createElement('p');
          date.textContent = entry.end ? `${entry.start} - ${entry.end}` : entry.start;
          article.append(date);
        }
        if (translation && typeof translation.incomplete !== 'boolean') {
          throw new Error('The test content response is invalid.');
        }
        if (selectedLanguage !== 'en' && (!translation || translation.incomplete)) {
          const note = document.createElement('p');
          note.textContent = 'A saved translation is missing or incomplete; English is shown where needed.';
          article.append(note);
        }
        article.append(text);
        fragment.append(article);
      }
      list.append(fragment);
      status.textContent = data.entries.length ? `Loaded ${data.entries.length} test item(s).` : 'No test content is available.';
    } catch (error) {
      status.textContent = error.message || 'Test content could not be loaded.';
    } finally {
      button.disabled = false;
      kind.disabled = false;
      language.disabled = false;
    }
  });
})();
