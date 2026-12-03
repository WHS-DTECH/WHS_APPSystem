(() => {
  const search = document.getElementById('la-search');
  const searchStatus = document.getElementById('la-search-status');
  if (search && searchStatus) {
    search.addEventListener('input', () => {
      searchStatus.textContent = search.value.trim()
        ? 'No connected tasks or resources are available to search yet.'
        : 'Search will cover connected team work, Trello tasks and resources. No search sources are connected yet.';
    });
  }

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
        subjectStatus.textContent = button.dataset.subject === 'all'
          ? 'Choose a subject to focus its assignments, submissions and folders.'
          : `${button.dataset.subject} selected. No assignment, submission or folder records are connected yet.`;
      }
    });
  });
})();
