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
