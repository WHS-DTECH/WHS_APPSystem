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

  function safeCardUrl(value) {
    const url = new URL(value);
    if (url.origin !== 'https://trello.com' || url.username || url.password || url.search || url.hash ||
        !/^\/c\/[A-Za-z0-9]+(?:\/[^/]+)?$/.test(url.pathname)) {
      throw new Error('Invalid card URL.');
    }
    return url.href;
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
        !card || typeof card.title !== 'string' || typeof card.url !== 'string')) {
        throw new Error('Invalid Staff Overview response.');
      }
      if (!data.cards.length) {
        status.textContent = 'No Staff Overview cards.';
        return;
      }

      for (const card of data.cards) {
        const link = document.createElement('a');
        link.className = 'la-staff-overview-card';
        link.href = safeCardUrl(card.url);
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = card.title;
        cards.appendChild(link);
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
