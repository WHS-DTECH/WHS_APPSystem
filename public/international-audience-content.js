'use strict';

window.createInternationalContentViewer = ({ baseUrl, authorization }) => {
  const form = document.getElementById('audience-content-form');
  const kind = document.getElementById('audience-content-kind');
  const language = document.getElementById('audience-content-language');
  const status = document.getElementById('audience-content-status');
  const list = document.getElementById('audience-content-list');
  const button = form.querySelector('button');
  let version = 0;
  let mapUrl = null;

  function reset() {
    version += 1;
    list.replaceChildren();
    if (mapUrl) URL.revokeObjectURL(mapUrl);
    mapUrl = null;
    language.disabled = kind.value === 'map';
    status.textContent = 'Load content when ready.';
    button.disabled = false;
  }

  kind.addEventListener('change', reset);
  language.addEventListener('change', reset);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const request = ++version;
    const selectedKind = kind.value;
    const selectedLanguage = language.value;
    button.disabled = true;
    list.replaceChildren();
    if (mapUrl) URL.revokeObjectURL(mapUrl);
    mapUrl = null;
    status.textContent = 'Loading content...';
    try {
      const headers = authorization ? { Authorization: `Bearer ${await authorization()}` } : {};
      if (request !== version) return;
      const url = selectedKind === 'map' ? `${baseUrl}/map` :
        `${baseUrl}/content/${encodeURIComponent(selectedKind)}?language=${encodeURIComponent(selectedLanguage)}`;
      const response = await fetch(url, {
        headers, credentials: authorization ? 'omit' : 'same-origin', cache: 'no-store'
      });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Content is temporarily unavailable.');
      }
      if (selectedKind === 'map') {
        const image = await response.blob();
        if (image.type !== 'image/jpeg') throw new Error('The school map response is invalid.');
        if (request !== version) return;
        mapUrl = URL.createObjectURL(image);
        const link = document.createElement('a');
        const map = document.createElement('img');
        link.href = mapUrl;
        link.target = '_blank';
        link.rel = 'noopener';
        map.src = mapUrl;
        map.alt = 'Westland High School map. Open the image to zoom in.';
        map.className = 'international-school-map';
        link.append(map);
        list.replaceChildren(link);
        status.textContent = 'School map loaded. Open the image to zoom in.';
        return;
      }
      const data = await response.json();
      if (!Array.isArray(data.entries)) throw new Error('The content response is invalid.');
      const fragment = document.createDocumentFragment();
      for (const entry of data.entries) {
        if (!entry || typeof entry.title !== 'string' || typeof entry.text !== 'string' ||
            !['en', selectedLanguage].includes(entry.language) ||
            (selectedKind === 'calendar' &&
              (typeof entry.start !== 'string' || (entry.end !== null && typeof entry.end !== 'string')))) {
          throw new Error('The content response is invalid.');
        }
        const article = document.createElement('article');
        const heading = document.createElement('h3');
        const text = document.createElement('pre');
        heading.textContent = entry.title;
        text.textContent = entry.text;
        article.append(heading);
        if (selectedKind === 'calendar') {
          const date = document.createElement('p');
          date.textContent = entry.end ? `${entry.start} - ${entry.end}` : entry.start;
          article.append(date);
        }
        if (selectedLanguage !== 'en' && entry.language === 'en') {
          const fallback = document.createElement('p');
          fallback.textContent = 'A reviewed translation is unavailable; English is shown.';
          article.append(fallback);
        }
        article.append(text);
        fragment.append(article);
      }
      if (request !== version) return;
      list.replaceChildren(fragment);
      status.textContent = data.entries.length ? 'Content loaded.' : 'No content is available.';
    } catch (error) {
      if (request === version) {
        list.replaceChildren();
        status.textContent = error.message || 'Content could not be loaded.';
      }
    } finally {
      if (request === version) button.disabled = false;
    }
  });
  reset();
  return { reset };
};
