(() => {
  const subjectStatus = document.getElementById('la-subject-status');
  const subjects = document.querySelectorAll('[data-subject]');
  subjects.forEach((button) => {
    button.addEventListener('click', () => {
      subjects.forEach((item) => {
        const selected = item === button;
        item.classList.toggle('is-active', selected);
        item.setAttribute('aria-pressed', String(selected));
      });
      if (subjectStatus) {
        if (subjectStatus.dataset.context === 'course') {
          subjectStatus.textContent = button.dataset.subject === 'all'
            ? 'Choose a subject. Disciplines & Strands resources are not connected yet.'
            : `${button.dataset.subject} selected. Disciplines & Strands resources are not connected yet.`;
        } else {
          subjectStatus.textContent = button.dataset.subject === 'all'
            ? 'Choose a subject to focus its assignments, submissions and folders.'
            : `${button.dataset.subject} selected. No assignment, submission or folder records are connected yet.`;
        }
      }
    });
  });
})();

(() => {
  const panel = document.getElementById('la-staff-overview');
  if (!panel) return;

  const status = document.getElementById('la-staff-overview-status');
  const cards = document.getElementById('la-staff-overview-cards');
  const retry = document.getElementById('la-staff-overview-retry');
  const checklistPanel = document.getElementById('la-checklist-panel');
  const checklistHeading = document.getElementById('la-checklist-heading');
  const checklistStatus = document.getElementById('la-checklist-status');
  const checklistItems = document.getElementById('la-checklist-items');
  const checklistClose = document.getElementById('la-checklist-close');
  const checklistRefresh = document.getElementById('la-checklist-refresh');
  const checklistTrello = document.getElementById('la-checklist-trello');
  let selectedCard, selectedButton, csrf, requestVersion = 0, saving = false;

  function safeCardUrl(value) {
    const url = new URL(value);
    if (url.origin !== 'https://trello.com' || url.username || url.password || url.search || url.hash ||
        !/^\/c\/[A-Za-z0-9]+(?:\/[^/]+)?$/.test(url.pathname)) {
      throw new Error('Invalid card URL.');
    }
    return url.href;
  }

  async function checklistRequest(url, options = {}) {
    const response = await fetch(url, { cache: 'no-store', ...options });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'The checklist could not be loaded. Please refresh it.');
    if (!Array.isArray(data.checklists) || data.checklists.some(list =>
      !list || typeof list.name !== 'string' || !/^[0-9a-f]{24}$/i.test(list.id) ||
      !Array.isArray(list.checkItems) || list.checkItems.some(item =>
        !item || typeof item.name !== 'string' || !/^[0-9a-f]{24}$/i.test(item.id) ||
        !['complete', 'incomplete'].includes(item.state)))) {
      throw new Error('Invalid checklist response. Please refresh it.');
    }
    return data;
  }

  function setSaving(value) {
    saving = value;
    checklistClose.disabled = value;
    checklistRefresh.disabled = value;
    cards.querySelectorAll('button').forEach(button => { button.disabled = value; });
    document.querySelectorAll('[data-strand]').forEach(button => { button.disabled = value; });
    checklistItems.querySelectorAll('input').forEach(input => { input.disabled = value; });
  }

  function renderChecklists(lists) {
    checklistItems.replaceChildren();
    let total = 0, complete = 0;
    for (const list of lists) {
      const section = document.createElement('section');
      section.className = 'la-checklist-group';
      const heading = document.createElement('h4');
      heading.textContent = list.name;
      section.appendChild(heading);
      for (const item of list.checkItems) {
        total++;
        if (item.state === 'complete') complete++;
        const label = document.createElement('label');
        label.className = 'la-checklist-item';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = item.state === 'complete';
        const text = document.createElement('span');
        text.textContent = item.name;
        input.addEventListener('change', async () => {
          const state = input.checked ? 'complete' : 'incomplete';
          setSaving(true);
          checklistStatus.textContent = 'Saving to Trello...';
          let confirmed = false;
          try {
            const data = await checklistRequest(panel.dataset.api + '/cards/' + selectedCard.id +
              '/checklists/' + list.id + '/items/' + item.id, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json', 'x-staff-overview-csrf': csrf },
              body: JSON.stringify({ state, expectedState: item.state })
            });
            renderChecklists(data.checklists);
            confirmed = true;
          } catch (error) {
            input.checked = item.state === 'complete';
            checklistStatus.textContent = error.message + ' Refresh to check the saved state.';
          } finally {
            setSaving(false);
            if (!confirmed) checklistItems.querySelectorAll('input').forEach(entry => { entry.disabled = true; });
          }
        });
        label.appendChild(input);
        label.appendChild(text);
        section.appendChild(label);
      }
      checklistItems.appendChild(section);
    }
    checklistStatus.textContent = total ? `${complete} of ${total} complete` : 'No checklist items on this card.';
  }

  async function openChecklist(card, button) {
    if (saving) return;
    const strandPanel = document.getElementById('la-strand-panel');
    if (strandPanel && !strandPanel.hidden) document.getElementById('la-strand-close').click();
    selectedCard = card;
    selectedButton = button;
    const version = ++requestVersion;
    cards.querySelectorAll('button').forEach(entry => entry.setAttribute('aria-expanded', String(entry === button)));
    checklistPanel.hidden = false;
    panel.closest('main').classList.add('la-checklist-open');
    checklistHeading.textContent = card.title + ' checklist';
    checklistTrello.href = safeCardUrl(card.url);
    checklistHeading.focus();
    checklistItems.replaceChildren();
    checklistStatus.textContent = 'Loading checklist...';
    try {
      const data = await checklistRequest(panel.dataset.api + '/cards/' + card.id + '/checklists');
      if (version !== requestVersion) return;
      if (typeof data.csrf !== 'string' || !data.csrf) throw new Error('Your session changed. Refresh the checklist.');
      csrf = data.csrf;
      renderChecklists(data.checklists);
    } catch (error) {
      if (version === requestVersion) checklistStatus.textContent = error.message;
    }
  }

  if (checklistPanel) {
    checklistClose.addEventListener('click', () => {
      ++requestVersion;
      checklistPanel.hidden = true;
      panel.closest('main').classList.remove('la-checklist-open');
      selectedButton?.setAttribute('aria-expanded', 'false');
      selectedButton?.focus();
    });
    checklistRefresh.addEventListener('click', () => openChecklist(selectedCard, selectedButton));
  }

  async function loadCards() {
    retry.hidden = true;
    retry.disabled = true;
    cards.replaceChildren();
    status.textContent = 'Loading Staff Overview...';

    try {
      const response = await fetch(panel.dataset.api, {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      if (!response.ok) throw new Error('Staff Overview request failed.');
      const data = await response.json();
      if (!Array.isArray(data?.cards) || data.cards.some(card =>
        !card || !/^[0-9a-f]{24}$/i.test(card.id) || typeof card.title !== 'string' || typeof card.url !== 'string')) {
        throw new Error('Invalid Staff Overview response.');
      }
      if (!data.cards.length) {
        status.textContent = 'No Staff Overview cards.';
        return;
      }

      for (const card of data.cards) {
        safeCardUrl(card.url);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'la-staff-overview-card';
        button.textContent = card.title;
        button.setAttribute('aria-controls', 'la-checklist-panel');
        button.setAttribute('aria-expanded', 'false');
        button.addEventListener('click', () => openChecklist(card, button));
        cards.appendChild(button);
      }
      status.textContent = '';
    } catch {
      status.textContent = 'Staff Overview is unavailable';
      retry.hidden = false;
    } finally {
      retry.disabled = false;
    }
  }

  retry.addEventListener('click', loadCards);
  loadCards();
})();

(() => {
  const host = document.getElementById('la-strand-summary');
  if (!host) return;
  const panel = document.getElementById('la-strand-panel');
  const heading = document.getElementById('la-strand-heading');
  const budget = document.getElementById('la-strand-budget');
  const status = document.getElementById('la-strand-status');
  const magazine = document.getElementById('la-strand-magazine');
  const magazineDetails = document.getElementById('la-strand-magazine-details');
  const magazineYear = document.getElementById('la-strand-magazine-year');
  const magazineStatus = document.getElementById('la-strand-magazine-status');
  const close = document.getElementById('la-strand-close');
  const buttons = document.querySelectorAll('[data-strand]');
  const main = panel.closest('main');
  const disciplines = { text: 'TEXT', food: 'FOOD', dtech: 'DTECH', wood: 'WOOD' };
  let selectedButton, selected, version = 0, loading = false;
  let magazineVersion = 0, magazineLoading = false;
  function textNode(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }
  function magazineRow(list, label, text, tone, detail) {
    const group = document.createElement('div');
    group.className = 'la-strand-magazine-row' + (tone ? ' la-strand-magazine-' + tone : '');
    const value = textNode('dd', text);
    if (detail) value.append(textNode('small', detail));
    group.append(textNode('dt', label), value);
    list.append(group);
  }
  const deliveryTone = status => ['Submitted', 'Not required'].includes(status) ? 'clear'
    : status === 'Not Submitted' ? 'danger' : 'review';
  const deliveryText = status => status === 'Submitted' ? 'Filed in Pounamu' : status === 'Not Submitted' ? 'Not filed' : status;

  async function load(force = false) {
    if (panel.hidden || document.visibilityState === 'hidden' || (loading && !force)) return;
    const request = ++version;
    loading = true;
    if (force) {
      budget.textContent = 'Budget - loading...';
      budget.setAttribute('aria-busy', 'true');
      status.hidden = true;
      status.textContent = '';
    }
    try {
      const response = await fetch(host.dataset.api, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok && !response.headers.get('content-type')?.includes('application/json')) {
        throw new Error('Budget access could not be verified. Reload the page and retry.');
      }
      const result = await response.json();
      if (request !== version) return;
      if (!response.ok) throw new Error(result.error || 'The latest budget percentage is unavailable.');
      const percentage = result.percentages?.[selected];
      if (typeof percentage !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(percentage)) {
        throw new Error('The latest MONTY has no verified budget percentage for ' + disciplines[selected] + '.');
      }
      const label = 'Budget - ' + percentage + '%';
      if (budget.textContent !== label) budget.textContent = label;
      status.hidden = true;
      status.textContent = '';
    } catch (error) {
      if (request !== version) return;
      budget.textContent = 'Budget - % unavailable';
      status.textContent = error.message + ' Open the budget link for details, to connect Google or retry.';
      status.hidden = false;
    } finally {
      if (request === version) {
        loading = false;
        budget.setAttribute('aria-busy', 'false');
      }
    }
  }
  async function loadMagazine(force = false) {
    if (!magazine || panel.hidden || document.visibilityState === 'hidden' || (magazineLoading && !force)) return;
    const request = ++magazineVersion;
    magazineLoading = true;
    if (force) {
      magazine.href = host.dataset.publicationsUrl;
      magazineYear.textContent = '';
      magazineDetails.replaceChildren(textNode('p', 'Loading magazine status...'));
      magazine.setAttribute('aria-busy', 'true');
      magazineStatus.hidden = true;
      magazineStatus.textContent = '';
    }
    try {
      const response = await fetch(host.dataset.publicationsApi,
        { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok && !response.headers.get('content-type')?.includes('application/json')) {
        throw new Error('School Magazine access could not be verified. Reload the page and retry.');
      }
      const result = await response.json();
      if (request !== magazineVersion) return;
      if (!response.ok) throw new Error(result.error || 'School Magazine statuses are unavailable.');
      const subject = result.subjects?.[selected];
      const submitted = ['Submitted', 'Not Submitted', 'Not verified'];
      const validCount = value => value === null || (Number.isSafeInteger(value) && value >= 0);
      if (![2026, 2027].includes(result.year) || typeof subject?.lead !== 'string' || !subject.lead.trim() ||
          !submitted.includes(subject.articleStatus) || (selected === 'dtech' && !submitted.includes(subject.holaStatus)) ||
          ![...submitted, 'Not required', 'Submitted (needs confirmation)'].includes(subject.imageStatus) ||
          !['Embedded images', 'Image-free', 'Not verified'].includes(subject.textStatus) ||
          typeof subject.nextAction !== 'string' || !subject.nextAction.trim() ||
          ![subject.working, subject.pounamu].every(copy => copy && validCount(copy.embedded) && validCount(copy.separate))) {
        throw new Error('The current contribution year has no verified School Magazine summary for ' + disciplines[selected] + '.');
      }
      magazine.href = host.dataset.publicationsUrl + '?year=' + result.year;
      magazineYear.textContent = String(result.year);
      const lead = textNode('strong', disciplines[selected] + '-LEAD: ' + subject.lead);
      const list = document.createElement('dl');
      const copyCounts = (field, unit) => ['working', 'pounamu'].map(location =>
        (location === 'working' ? 'Working: ' : 'Pounamu: ') +
        (subject[location][field] === null ? 'Not verified' : subject[location][field] + ' ' + unit)).join('; ');
      magazineRow(list, 'Pounamu article', deliveryText(subject.articleStatus), deliveryTone(subject.articleStatus));
      magazineRow(list, 'Text version', subject.textStatus === 'Embedded images' ? 'Contains images - image-free copy needed' : subject.textStatus,
        subject.textStatus === 'Embedded images' ? 'danger' : subject.textStatus === 'Image-free' ? 'clear' : 'review',
        copyCounts('embedded', 'embedded images'));
      magazineRow(list, 'Separate images', subject.imageStatus, deliveryTone(subject.imageStatus), copyCounts('separate', 'files'));
      if (selected === 'dtech') magazineRow(list, 'Overall HOLA article', deliveryText(subject.holaStatus), deliveryTone(subject.holaStatus));
      magazineRow(list, 'Next action', subject.nextAction);
      magazineDetails.replaceChildren(lead, list);
      magazineStatus.hidden = true;
      magazineStatus.textContent = '';
    } catch (error) {
      if (request !== magazineVersion) return;
      magazine.href = host.dataset.publicationsUrl;
      magazineYear.textContent = '';
      magazineDetails.replaceChildren(textNode('p', 'School Magazine status unavailable'));
      magazineStatus.textContent = error.message + ' Open Publication Audit for the current contribution year to check or refresh its files.';
      magazineStatus.hidden = false;
    } finally {
      if (request === magazineVersion) {
        magazineLoading = false;
        magazine.setAttribute('aria-busy', 'false');
      }
    }
  }
  const refresh = () => Promise.all([load(), loadMagazine()]);
  function open(button) {
    const staffPanel = document.getElementById('la-checklist-panel');
    const staffClose = document.getElementById('la-checklist-close');
    if (staffClose?.disabled) return;
    if (staffPanel && !staffPanel.hidden) staffClose.click();
    selectedButton = button;
    selected = button.dataset.strand;
    heading.textContent = disciplines[selected] + ' Strand Overview';
    budget.href = host.dataset.budgetUrl + '?tab=' + selected;
    for (const row of buttons) row.setAttribute('aria-expanded', String(row === button));
    panel.hidden = false;
    main.classList.add('la-strand-open');
    heading.focus();
    load(true);
    loadMagazine(true);
  }
  for (const button of buttons) button.addEventListener('click', () => open(button));
  close.addEventListener('click', () => {
    ++version;
    ++magazineVersion;
    loading = false;
    magazineLoading = false;
    budget.setAttribute('aria-busy', 'false');
    magazine?.setAttribute('aria-busy', 'false');
    panel.hidden = true;
    main.classList.remove('la-strand-open');
    selectedButton?.setAttribute('aria-expanded', 'false');
    selectedButton?.focus();
  });
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') close.click(); });
  globalThis.addEventListener('focus', refresh);
  globalThis.addEventListener('pageshow', event => { if (event.persisted) refresh(); });
  document.addEventListener('visibilitychange', refresh);
  setInterval(refresh, 5 * 60 * 1000);
  const initial = new URL(location.href).searchParams.get('strand');
  const button = [...buttons].find(row => row.dataset.strand === initial);
  if (button) open(button);
})();
