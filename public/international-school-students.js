'use strict';

(() => {
  const load = document.getElementById('load-students');
  const filter = document.getElementById('student-filter');
  const status = document.getElementById('students-status');
  const list = document.getElementById('students-list');
  let students = null;

  function render() {
    if (!students) return;
    const term = filter.value.trim().toLowerCase();
    const visible = students.filter((student) =>
      [student.name, student.email, student.uid].some((value) => value && value.toLowerCase().includes(term)));
    const fragment = document.createDocumentFragment();
    for (const student of visible) {
      const article = document.createElement('article');
      const heading = document.createElement('h2');
      const details = document.createElement('p');
      const identity = document.createElement('p');
      heading.textContent = student.name || 'Name not recorded';
      details.textContent = `${student.email || 'Email not recorded'} - ${
        student.isActive === true ? 'Active' : student.isActive === false ? 'Inactive' : 'Status unknown'
      }`;
      identity.textContent = `International ID: ${student.uid}`;
      article.append(heading, details, identity);
      fragment.append(article);
    }
    list.replaceChildren(fragment);
    status.textContent = visible.length ? `${visible.length} student(s) shown.` : 'No matching students.';
  }

  filter.addEventListener('input', render);
  load.addEventListener('click', async () => {
    load.disabled = true;
    students = null;
    list.replaceChildren();
    status.textContent = 'Loading students...';
    try {
      const response = await fetch('/international-school/students', { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Students are temporarily unavailable.');
      }
      const data = await response.json();
      if (!Array.isArray(data.students) || !data.students.every((student) =>
        student && typeof student.uid === 'string' &&
        (student.name === null || typeof student.name === 'string') &&
        (student.email === null || typeof student.email === 'string') &&
        (student.isActive === null || typeof student.isActive === 'boolean'))) {
        throw new Error('The student overview response is invalid.');
      }
      students = data.students;
      render();
    } catch (error) {
      status.textContent = error.message || 'Students could not be loaded.';
    } finally {
      load.disabled = false;
    }
  });
  status.textContent = 'Load students when ready.';
  if (load.dataset?.autoLoad === 'true') load.click();
})();
