const failure = (message, status = 400) => Object.assign(new Error(message), { status });
const clean = (value, limit) => {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    throw failure('Use plain text within the displayed article builder limits.');
  }
  return value.trim();
};

function suggestions(profiles, year) {
  return profiles.flatMap(person => person.data.events.filter(event => event.confirmed &&
    ((event.year === year && ['technology-start', 'technology-end', 'school-end', 'leave', 'cover', 'reduced-allocation'].includes(event.type)) ||
     (event.type === 'continuation' && event.year === year + 1))).map(event => ({
    id: person.id + '/' + event.id, staffId: person.id, name: person.name,
    type: event.type, year: event.year, term: event.term, role: event.role,
    endYear: event.endYear, endTerm: event.endTerm, actingRole: event.actingRole, plan: event.plan, publicationText: event.publicationText
  }))).sort((a, b) => a.term - b.term || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function builderInput(value) {
  if (!value || typeof value !== 'object' || !value.highlight || typeof value.highlight.include !== 'boolean' ||
      !Array.isArray(value.team) || value.team.length > 100 ||
      !Array.isArray(value.selected) || value.selected.length > 200 ||
      value.selected.some(id => typeof id !== 'string' || id.length > 150) ||
      new Set(value.selected).size !== value.selected.length || typeof value.includeAhead !== 'boolean') {
    throw failure('Enter valid article builder selections.');
  }
  const wording = value.wording === undefined ? {} : value.wording;
  if (!wording || typeof wording !== 'object' || Array.isArray(wording) || Object.keys(wording).length > 200 ||
      Object.keys(wording).some(id => id.length > 150)) throw failure('Enter valid publication wording.');
  const topHighlights = value.topHighlights === undefined ? [] : value.topHighlights;
  if (!Array.isArray(topHighlights) || topHighlights.length > 2 ||
      topHighlights.some(entry => !entry || typeof entry.include !== 'boolean' || typeof entry.id !== 'string') ||
      new Set(topHighlights.map(entry => entry.id.trim())).size !== topHighlights.length) {
    throw failure('Choose zero, one or two distinct Top10 events.');
  }
  return {
    topHighlights: topHighlights.map(entry => ({
      id: clean(entry.id, 301), title: clean(entry.title, 2000), date: clean(entry.date === undefined ? '' : entry.date, 200),
      term: clean(entry.term === undefined ? '' : entry.term, 100), include: entry.include,
      headline: clean(entry.headline, 2000), details: clean(entry.details, 4000), response: clean(entry.response, 4000)
    })),
    highlight: { include: value.highlight.include, headline: clean(value.highlight.headline, 2000),
      details: clean(value.highlight.details, 4000), response: clean(value.highlight.response, 4000) },
    team: value.team.map(person => {
      if (!person || typeof person.include !== 'boolean' || !Number.isInteger(person.order) || person.order < 1 || person.order > 1000) {
        throw failure('Choose each team member publication selection and article order.');
      }
      const name = clean(person.name, 200);
      if (person.include && !name) throw failure('Give included team members a public display name.');
      const staffId = person.staffId === undefined ? undefined : clean(person.staffId, 100);
      if (staffId === '') throw failure('Choose a linked Staff Profile or leave a manual team entry unlinked.');
      return { include: person.include, name, role: clean(person.role, 200), order: person.order,
        ...(staffId ? { staffId } : {}) };
    }),
    selected: [...value.selected],
    wording: Object.fromEntries(Object.entries(wording).map(([id, text]) => [id, clean(text, 2000)])),
    includeAhead: value.includeAhead, ahead: clean(value.ahead, 4000)
  };
}

function buildArticle(input, entries) {
  const selected = input.selected.map(id => {
    const entry = entries.find(item => item.id === id);
    if (!entry) throw failure('A selected staffing entry is no longer confirmed for this year. Refresh suggestions and review your selections.', 409);
    return { ...entry, publicationText: Object.hasOwn(input.wording, id) ? input.wording[id] : entry.publicationText };
  });
  const sections = [];
  for (const highlight of input.topHighlights || []) {
    if (highlight.include) sections.push([highlight.headline, highlight.details, highlight.response].filter(Boolean).join('\n\n'));
  }
  if (input.highlight.include) sections.push([input.highlight.headline, input.highlight.details, input.highlight.response].filter(Boolean).join('\n\n'));
  const team = input.team.filter(person => person.include).sort((a, b) => a.order - b.order);
  if (team.length) sections.push('Technology team\n\n' + team.map(person => person.name + (person.role ? ' (' + person.role + ')' : '')).join(', ') + '.');
  const sentence = entry => {
    const name = entry.name + (entry.role ? ' (' + entry.role + ')' : '');
    const end = entry.endYear ? ` through Term ${entry.endTerm}, ${entry.endYear}` : '';
    const wording = entry.type === 'technology-start' ? `${name} joined Technology in Term ${entry.term}${end}.`
      : entry.type === 'cover' ? `${name} provided temporary cover from Term ${entry.term}${end}.`
      : entry.type === 'leave' ? `${name} began a period of leave in Term ${entry.term}${end}.`
      : entry.type === 'reduced-allocation' ? `${name} had a reduced Technology teaching allocation from Term ${entry.term}${end} while serving as Acting ${entry.actingRole}.`
      : entry.type === 'school-end' ? `${name} left WHS in Term ${entry.term}.`
      : `${name} left the Technology team in Term ${entry.term}.`;
    const publicationText = entry.publicationText || '';
    const repeatsActingRole = entry.type === 'reduced-allocation' &&
      publicationText.trim().replace(/[.!?]+$/, '').trim().replace(/\s+/g, ' ').toLowerCase() ===
        `Acting ${entry.actingRole}`.toLowerCase();
    return wording + (publicationText && !repeatsActingRole ? ' ' + publicationText : '');
  };
  for (const [heading, types] of [
    ['New to Technology', ['technology-start', 'cover']],
    ['Leaving staff and staff on leave', ['technology-end', 'school-end', 'leave']],
    ['Reduced Time Allocation', ['reduced-allocation']]
  ]) {
    const groups = [1, 2, 3, 4].flatMap(term => {
      const members = selected.filter(entry => entry.term === term && types.includes(entry.type));
      return members.length ? [`Term ${term}\n\n${members.map(sentence).join('\n\n')}`] : [];
    });
    if (groups.length) sections.push(heading + '\n\n' + groups.join('\n\n'));
  }
  const plans = selected.filter(entry => entry.type === 'continuation').map(entry =>
    `${entry.name}${entry.role ? ' (' + entry.role + ')' : ''} is confirmed to ${entry.plan === 'returning' ? 'return to' : 'continue with'} the Technology team in ${entry.year}.` +
    (entry.publicationText ? ' ' + entry.publicationText : ''));
  if (input.includeAhead && input.ahead) plans.push(input.ahead);
  if (plans.length) sections.push('Looking ahead\n\n' + plans.join('\n\n'));
  return sections.filter(Boolean).join('\n\n');
}

module.exports = { builderInput, suggestions, buildArticle };
