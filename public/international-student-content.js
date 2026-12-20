'use strict';

const form = document.getElementById('audience-content-form');
const kind = document.getElementById('audience-content-kind');
const heading = document.getElementById('audience-content-heading');
const headings = { information: 'Information', activities: 'Activities', calendar: 'Event Calendar', map: 'School Map' };
const baseUrl = document.body.dataset.contentBase;
window.createInternationalContentViewer({ baseUrl, embedGoogle: true,
  sharedMapUrl: baseUrl === '/international' ? '/international/map-image' : undefined });
form.addEventListener('submit', () => { heading.textContent = headings[kind.value]; });
form.requestSubmit();
