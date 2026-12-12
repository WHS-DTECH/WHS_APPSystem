'use strict';

window.renderInternationalContentText = (element, text, { bold = false } = {}) => {
  const pattern = bold
    ? /\b(?:https?:\/\/|www\.)[^\s<>"']+|\*\*[^*\r\n]+\*\*/gi
    : /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
  const matches = [...text.matchAll(pattern)];
  if (!matches.length) {
    element.textContent = text;
    return;
  }
  element.replaceChildren();
  let position = 0;
  for (const match of matches) {
    element.append(document.createTextNode(text.slice(position, match.index)));
    if (match[0].startsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = match[0].slice(2, -2);
      element.append(strong);
      position = match.index + match[0].length;
      continue;
    }
    const urlText = match[0].replace(/[.,!?;:]+$/, '');
    let url;
    try { url = new URL(/^www\./i.test(urlText) ? `https://${urlText}` : urlText); }
    catch {
      element.append(document.createTextNode(match[0]));
      position = match.index + match[0].length;
      continue;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      element.append(document.createTextNode(match[0]));
    } else {
      const link = document.createElement('a');
      link.href = url.href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'international-content-link';
      link.textContent = urlText;
      element.append(link, document.createTextNode(match[0].slice(urlText.length)));
    }
    position = match.index + match[0].length;
  }
  element.append(document.createTextNode(text.slice(position)));
};
