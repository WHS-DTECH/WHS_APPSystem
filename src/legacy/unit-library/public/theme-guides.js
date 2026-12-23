(() => {
  'use strict';
  const search = document.getElementById('theme-index-search');
  const status = document.getElementById('theme-index-status');
  const rows = document.getElementById('theme-index-rows');
  const list = document.getElementById('theme-index-list');
  const page = document.getElementById('theme-guide-page');
  const boardPhaseImages = new Map([
    ['Phase 1 — Design Prototype', '1mhS50AAD1_iw5EkB4zMrbg058cI57YTD'],
    ['Phase 2 — Front-end Coded Prototype', '1lPNxycy4waZm5cM28I8_aWQ9EVKfGU9r'],
    ['Phase 3 — Back-end Programmed Prototype', '1sbY4plwDxBzku5F7rVmm7lcoskQAtFdf'],
    ['Phase 4 — Assessment', '1U57KlsczkwRyQx0G68rlW6IoOB2mI2YR']
  ]);
  let guides = [], lastError = '';

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function renderIndex() {
    const query = search.value.trim().toLocaleLowerCase();
    const matching = guides.filter(guide => [guide.title, guide.years, guide.id,
      ...guide.plans.flatMap(plan => [plan.topic, plan.title, plan.years, plan.id])]
      .some(value => value.toLocaleLowerCase().includes(query)));
    rows.replaceChildren();
    if (!matching.length) {
      rows.append(element('p', guides.length ? 'No Theme Guides match this search.' : 'No Theme Guides have been synced.'));
      return;
    }
    const headings = element('div', undefined, 'theme-index-heading');
    headings.append(element('strong', 'Title'), element('strong', 'Year Groups'));
    rows.append(headings);
    for (const guide of matching) {
      const row = element('div', undefined, 'theme-index-row');
      const title = element('div');
      const link = element('a', guide.title);
      link.href = '#theme=' + encodeURIComponent(guide.id);
      title.append(link);
      row.append(title, element('span', guide.years));
      rows.append(row);
    }
  }
  function planCard(plan) {
    const card = element('article', undefined, 'theme-unit-card');
    const title = [plan.topic, plan.title && plan.title !== plan.topic ? plan.title : ''].filter(Boolean).join(' — ') || plan.id;
    const heading = element('h4');
    if (plan.available || (plan.available === undefined && plan.unitId)) {
      const link = element('a', title);
      link.href = plan.available ? '#plan=' + encodeURIComponent(plan.id) + '&topic=' + encodeURIComponent(plan.topic) :
        '#unit=' + encodeURIComponent(plan.unitId);
      link.addEventListener('click', () => document.getElementById('library-tab-units').click());
      heading.append(link);
    } else heading.append(element('span', title));
    card.append(heading);
    if (plan.years) card.append(element('p', 'Years ' + plan.years, 'theme-unit-years'));
    if (plan.notes) card.append(element('p', plan.notes));
    if (plan.issue) card.append(element('p', plan.issue + ' (' + plan.id + ')', 'theme-warning'));
    return card;
  }
  function section(title) {
    const node = element('section', undefined, 'theme-section');
    node.append(element('h3', title));
    return node;
  }
  function tableDetails(title, table) {
    if (!table || !table.rows.length) return null;
    const details = element('details', undefined, 'theme-table-details');
    details.append(element('summary', title));
    if (table.legend) details.append(element('p', table.legend, 'theme-note'));
    const wrapper = element('div', undefined, 'theme-table-wrap'), result = element('table');
    const head = element('thead'), header = element('tr');
    table.headings.forEach(label => {
      const cell = element('th', label);
      cell.setAttribute('scope', 'col');
      header.append(cell);
    });
    head.append(header);
    const body = element('tbody');
    table.rows.forEach(row => {
      const tr = element('tr');
      row.forEach(value => tr.append(element('td', value)));
      body.append(tr);
    });
    result.append(head, body);
    wrapper.append(result);
    details.append(wrapper);
    return details;
  }
  function renderGuide(id) {
    list.hidden = true;
    page.hidden = false;
    page.replaceChildren();
    const back = element('a', '← Back to Theme Guides', 'theme-back');
    back.href = '#theme-guides';
    page.append(back);
    const guide = guides.find(item => item.id === id);
    if (!guide) {
      page.append(element('h2', 'Theme Guide unavailable'), element('p', 'This Theme Guide was not found in the latest sync.'));
      return;
    }
    if (lastError) {
      const warning = element('p', lastError, 'theme-warning');
      warning.setAttribute('role', 'alert');
      page.append(warning);
    }
    const boardGuide = guide.id === 'TH-DTECH-WHS-BOARD-GAME';
    const hero = element('header', undefined, 'theme-hero');
    hero.append(element('p', 'THEME GUIDE', 'theme-eyebrow'), element('h2', guide.title),
      element('p', 'Years ' + guide.years + (guide.status ? ' · ' + guide.status : ''), 'theme-meta'));
    const purpose = boardGuide ? guide.guideDetails?.introduction :
      guide.details?.overview.find(item => item.title === 'Teaching purpose')?.content;
    if (purpose) hero.append(element('p', purpose, 'theme-purpose'));
    if (!boardGuide || guide.guideDetails) {
      const source = element('a', 'Open Theme Guide source', 'theme-source');
      source.href = boardGuide ? (guide.guideUrl || guide.url) : guide.url;
      hero.append(source);
    }
    page.append(hero);

    if (boardGuide) {
      if (!guide.guideDetails) {
        page.append(element('p', 'The Theme Guide has not yet synced. Please check the sync status.', 'theme-warning'));
        return;
      }
      if (guide.guideDetails.metadata.length) {
        page.append(element('p', guide.guideDetails.metadata.join(' · '), 'theme-note'));
      }
      for (const data of guide.guideDetails.sections) {
        const content = section(data.title);
        let rows = data.rows;
        if (data.title === 'Theme Phases' && rows.length) {
          content.append(element('p', rows[0].filter(Boolean).join(' · '), 'theme-note'));
          rows = rows.slice(1);
        }
        const grid = element('div', undefined, 'theme-overview-grid');
        if ((data.title === 'Unit Weave' || data.title === 'Theme Phases') && rows.length) {
          const width = Math.max(...rows.map(row => row.length));
          for (let i = 0; i < width; i++) {
            const heading = rows[0][i];
            if (!heading && !rows.slice(1).some(row => row[i])) continue;
            const card = element('article', undefined, 'theme-overview-card');
            if (heading) card.append(element('h4', heading));
            const imageId = data.title === 'Theme Phases' && boardPhaseImages.get(heading);
            if (imageId) {
              const image = element('img', undefined, 'theme-phase-image');
              image.alt = '';
              image.loading = 'lazy';
              image.addEventListener('error', () => {
                image.hidden = true;
                const warning = element('p', 'Image unavailable. ', 'theme-warning');
                const link = element('a', 'Open image in Google Drive');
                link.href = 'https://drive.google.com/file/d/' + imageId + '/view';
                warning.append(link);
                card.append(warning);
              });
              image.src = 'https://lh3.googleusercontent.com/d/' + imageId + '=w1200';
              card.append(image);
            }
            rows.slice(1).forEach(row => { if (row[i]) card.append(element('p', row[i])); });
            grid.append(card);
          }
        } else {
          rows.forEach(row => {
            const card = element('article', undefined, 'theme-overview-card');
            if (row[0]) card.append(element('h4', row[0]));
            row.slice(1).forEach(value => { if (value) card.append(element('p', value)); });
            grid.append(card);
          });
        }
        content.append(grid);
        page.append(content);
      }
      return;
    }

    if (guide.details?.overview.length) {
      const overview = section('Theme overview');
      const grid = element('div', undefined, 'theme-overview-grid');
      for (const item of guide.details.overview.filter(item => item.title !== 'Document ID')) {
        const card = element('article', undefined, 'theme-overview-card');
        card.append(element('h4', item.title));
        if (item.content) card.append(element('p', item.content));
        if (item.notes) card.append(element('p', item.notes, 'theme-note'));
        grid.append(card);
      }
      overview.append(grid);
      page.append(overview);
    } else page.append(element('p', 'The guide details are not available in the synced worksheet. Open the source to view them.', 'theme-note'));

    const units = section('Topic / Year Group Unit Plans');
    units.append(element('p', 'The Unit Plans connected to this theme provide its curriculum components.'));
    if (guide.plans.length) {
      const grid = element('div', undefined, 'theme-unit-grid');
      guide.plans.forEach(plan => grid.append(planCard(plan)));
      units.append(grid);
    } else units.append(element('p', 'No linked Unit Plans are recorded for this guide.'));
    page.append(units);

    const stages = guide.details?.stages;
    if (stages?.rows.length) {
      const teaching = section('Teaching programme');
      teaching.append(element('p', 'The shared theme is differentiated across the year-level pathways.'));
      for (const row of stages.rows) {
        const card = element('article', undefined, 'theme-stage');
        card.append(element('h4', row[0]));
        const columns = element('div', undefined, 'theme-stage-columns');
        for (let i = 1; i < row.length; i++) {
          if (!row[i]) continue;
          const column = element('div');
          column.append(element('h5', stages.headings[i]), element('p', row[i]));
          columns.append(column);
        }
        card.append(columns);
        teaching.append(card);
      }
      page.append(teaching);
    }
    const details = guide.details;
    if (details) {
      const checklist = tableDetails('Quick-reference curriculum checklist', details.checklist);
      const coverage = tableDetails('Digital Technologies curriculum coverage', details.coverage);
      if (checklist || coverage || details.scope) {
        const curriculum = section('Curriculum connections');
        curriculum.append(element('p', 'Planned coverage is not evidence that teaching has been delivered.'));
        if (checklist) curriculum.append(checklist);
        if (coverage) curriculum.append(coverage);
        if (details.scope?.content) curriculum.append(element('p', details.scope.content));
        if (details.scope?.notes) curriculum.append(element('p', details.scope.notes, 'theme-note'));
        page.append(curriculum);
      }
    }
  }
  function navigate() {
    const hash = window.location.hash;
    if (hash.startsWith('#theme=')) {
      document.getElementById('library-tab-themes').click();
      const params = new URLSearchParams(hash.slice(1));
      renderGuide(params.get('theme'));
    } else if (hash === '#theme-guides') {
      document.getElementById('library-tab-themes').click();
      page.hidden = true;
      list.hidden = false;
    }
  }
  search.addEventListener('input', renderIndex);
  window.addEventListener('hashchange', navigate);
  fetch(document.body.dataset.libraryApi + 'theme-guides').then(async response => {
    if (!response.ok) throw new Error('Theme Guides could not be loaded. Please retry.');
    const data = await response.json();
    guides = data.guides || [];
    lastError = data.lastError || '';
    status.textContent = data.lastError || (data.syncedAt ?
      'Last synced: ' + new Date(data.syncedAt).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland' }) :
      'Theme Guides have not yet synced. Ask a Global administrator to check automatic spreadsheet sync.');
    status.setAttribute('role', data.lastError ? 'alert' : 'status');
    renderIndex();
    navigate();
  }).catch(error => {
    status.textContent = error.message;
    status.setAttribute('role', 'alert');
  });
})();
