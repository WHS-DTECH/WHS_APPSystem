(() => {
  const search = document.getElementById('team-search');
  const department = document.getElementById('team-department');
  const cards = [...document.querySelectorAll('[data-person]')];
  const status = document.getElementById('team-result-status');
  const empty = document.getElementById('team-no-results');
  const normalise = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const mine = JSON.parse(department.dataset.myDepartments).map(normalise);
  function filter() {
    const query = search.value.trim().toLowerCase();
    const selected = department.value;
    let count = 0;
    cards.forEach(card => {
      const matchesName = !query || card.dataset.name.includes(query) || card.dataset.code.includes(query);
      const names = JSON.parse(card.dataset.departments).map(normalise);
      const matchesDepartment = selected === 'all' || (selected === 'mine'
        ? names.some(name => mine.includes(name))
        : selected.startsWith('dept:') && names.includes(normalise(selected.slice(5))));
      card.hidden = !(matchesName && matchesDepartment);
      if (!card.hidden) count++;
      const link = card.querySelector('.la-profile-link');
      const target = new URL(link.href);
      if (selected) target.searchParams.set('department', selected);
      else target.searchParams.delete('department');
      link.href = target.href;
    });
    status.textContent = selected ? `${count} matching team ${count === 1 ? 'member' : 'members'}` : 'Choose a department to see team members.';
    empty.hidden = !selected || count > 0;
  }
  search.addEventListener('input', filter);
  department.addEventListener('change', filter);
})();
