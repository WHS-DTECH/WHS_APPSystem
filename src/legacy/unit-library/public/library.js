(() => {
  const form = document.getElementById('library-filters');
  const year = document.getElementById('library-year');
  const department = document.getElementById('library-department');
  const discipline = document.getElementById('library-discipline');
  const subject = document.getElementById('library-subject');
  const yearGroup = document.getElementById('library-year-group');
  const yearGroupStatus = document.getElementById('library-year-group-status');
  const status = document.getElementById('library-status');
  const profile = document.getElementById('library-profile');
  const syncPanel = document.getElementById('library-sync');
  const syncStatus = document.getElementById('library-sync-status');
  const syncCards = document.getElementById('library-sync-cards');
  const outlineCourse = document.getElementById('outline-course');
  const outlinePrevious = document.getElementById('outline-prev');
  const outlineNext = document.getElementById('outline-next');
  const outlineSelected = document.getElementById('outline-selected');
  const outlineClass = document.getElementById('outline-class');
  const outlineAllocation = document.getElementById('outline-allocation');
  const outlineInstructor = document.getElementById('outline-instructor');
  const outlineRoom = document.getElementById('outline-room');
  const outlinePeriods = document.getElementById('outline-periods');
  const outlineEvidence = document.getElementById('outline-evidence');
  const outlineStatus = document.getElementById('outline-status');
  const syncApi = document.body.dataset.libraryApi + 'sync/';
  let data, requestNumber = 0, evidenceRequestNumber = 0;
  let yearGroups;
  let canSync = false, syncStandards = [];
  let outlineCourses = [];
  const syncSources = new Map();
  const text = value => typeof value === 'string' && value.trim().length > 0;
  const labels = { TEXTILES: 'Textiles', WOOD: 'Woodwork', DTONLINE: 'DT Online' };
  const label = value => labels[value] || value;
  function el(tag, value = '', attributes = {}) {
    const node = document.createElement(tag);
    node.textContent = value;
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  }
  function message(value, failed = false) {
    status.textContent = value;
    status.setAttribute('role', failed ? 'alert' : 'status');
  }
  function options(select, choices, previous, empty) {
    select.replaceChildren();
    if (empty) select.append(el('option', empty, { value: '' }));
    choices.forEach(item => select.append(el('option', item.label, { value: item.id })));
    select.value = choices.some(item => item.id === previous) ? previous : empty ? '' : choices[0]?.id || '';
    select.disabled = choices.length === 0;
  }
  function selected() {
    return data?.departments.find(item => item.id === department.value);
  }
  function selectedYears() {
    const years = { junior: [7, 8], middle: [9, 10], senior: [11, 12, 13] };
    return years[yearGroup.value] || (yearGroup.value ? [Number(yearGroup.value)] : []);
  }
  function matchesYearGroup(area, item) {
    const wanted = selectedYears();
    const evidence = yearGroups?.departments.find(item => item.id === area.id);
    return !wanted.length || evidence?.classes.some(entry => entry.staffCode === item.staffCode &&
      entry.classCode === item.classCode && entry.yearLevels.some(level => wanted.includes(level)));
  }
  function outlineClasses(area) {
    return area.classes.filter(item => (!discipline.value || item.disciplineId === discipline.value) &&
      (!subject.value || item.subject === subject.value));
  }
  function filteredClasses(area) {
    return outlineClasses(area).filter(item => matchesYearGroup(area, item));
  }
  function updateFilters(reset = false) {
    const area = selected();
    const classes = area?.classes || [];
    const disciplines = new Map(classes.map(item => [item.disciplineId, item.discipline]));
    options(discipline, [...disciplines].map(([id, label]) => ({ id, label })),
      reset ? '' : discipline.value, 'All disciplines');
    const subjects = [...new Set(classes.filter(item => (!discipline.value || item.disciplineId === discipline.value) &&
      matchesYearGroup(area, item))
      .map(item => item.subject))].sort();
    options(subject, subjects.map(id => ({ id, label: label(id) })), reset ? '' : subject.value, 'All subjects');
    render();
  }
  function branch(title) {
    const node = el('details');
    node.append(el('summary', title));
    return node;
  }
  function groupBy(items, key) {
    const groups = new Map();
    items.forEach(item => {
      if (!groups.has(item[key])) groups.set(item[key], []);
      groups.get(item[key]).push(item);
    });
    return [...groups].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  }
  function showOutlineCourse() {
    const index = outlineCourses.findIndex(item => item.id === outlineCourse.value);
    const course = outlineCourses[index];
    outlineSelected.textContent = course ? course.course : 'No course selected';
    outlineClass.textContent = course ? course.classCode + ' · ' + course.period : 'Not available';
    outlineAllocation.textContent = timeAllocation(course);
    outlineInstructor.textContent = course?.instructors.length ? course.instructors.map(instructor => {
      const terms = [...instructor.terms].sort((a, b) => a - b);
      const period = course.terms.size > 1 && terms.length < course.terms.size
        ? ' — ' + (terms.length === 1 ? 'Term ' : 'Terms ') + terms.join(', ') : '';
      return instructor.name + ' (' + instructor.staffCode + ')' + period;
    }).join('; ') : 'Not confirmed';
    showOutlineRooms(course);
    showOutlinePeriods(course);
    showCourseEvidence(course);
    outlinePrevious.disabled = index <= 0;
    outlineNext.disabled = index < 0 || index === outlineCourses.length - 1;
    outlineStatus.textContent = course
      ? 'Course ' + (index + 1) + ' of ' + outlineCourses.length + ' · ' + course.discipline + ' · ' + label(course.subject)
      : 'No confirmed courses match the selected filters.';
  }
  async function showCourseEvidence(course) {
    const request = ++evidenceRequestNumber;
    outlineEvidence.replaceChildren();
    if (!course) {
      outlineEvidence.append(el('p', 'Select a course to see available standards or SLOs.'));
      return;
    }
    const bands = new Set(course.yearLevels.map(level => level <= 8 ? 'junior' : level <= 10 ? 'middle' : 'senior'));
    if (bands.size !== 1) {
      outlineEvidence.append(el('p', 'Standards or SLOs are unavailable until the course year group is confirmed.'));
      return;
    }
    const band = [...bands][0];
    outlineEvidence.append(el('p', 'Loading ' + (band === 'senior' ? 'standards' : 'SLOs') + '...'));
    try {
      const terms = course.timetablePeriods.has(null) ? [null] : [...course.terms].sort((a, b) => a - b);
      const response = await fetch(document.body.dataset.libraryApi + 'course-evidence', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ year: Number(year.value), area: selected().id, course: course.course,
          classCode: course.classCode, terms, band })
      });
      const result = await response.json();
      if (request !== evidenceRequestNumber) return;
      if (!response.ok) throw new Error(result.error || 'Course evidence could not be loaded.');
      const valid = result && result.kind === (band === 'senior' ? 'standards' : 'slos') &&
        typeof result.available === 'boolean' &&
        (result.syncedAt === null || typeof result.syncedAt === 'string' && Number.isFinite(Date.parse(result.syncedAt))) &&
        Array.isArray(result.warnings) && result.warnings.every(text) &&
        (result.kind === 'standards' ? Array.isArray(result.standards) && result.standards.every(item =>
          item && ['achievement', 'unit'].includes(item.kind) && /^\d{1,20}$/.test(item.number) &&
          /^\d{1,20}$/.test(item.version) && (item.external === null || typeof item.external === 'boolean')) :
          Array.isArray(result.groups) && result.groups.every(group => group && text(group.teacher) && text(group.staffCode) &&
            Array.isArray(group.terms) && group.terms.every(term => Number.isInteger(term) && term >= 1 && term <= 4) &&
            Array.isArray(group.fields) && group.fields.every(field => field && text(field.key) && text(field.label))));
      if (!valid) throw new Error('The course evidence response is invalid. Contact an administrator.');
      outlineEvidence.replaceChildren();
      if (result.kind === 'standards') {
        result.warnings.forEach(warning => outlineEvidence.append(el('p', warning, { class: 'library-muted' })));
        if (result.available) {
          for (const [heading, external] of [['Internals', false], ['Externals', true]]) {
            outlineEvidence.append(el('h5', heading));
            const standards = result.standards.filter(item => (item.external === true) === external);
            if (!standards.length) {
              outlineEvidence.append(el('p', 'None listed in the saved evidence.'));
              continue;
            }
            const list = el('ul');
            standards.forEach(item => list.append(el('li',
              (item.kind === 'achievement' ? 'Achievement Standard ' : 'Unit Standard ') + item.number + ' v' + item.version)));
            outlineEvidence.append(list);
          }
        }
        outlineEvidence.append(el('p', 'Credit points and grade breakdown are not linked yet.'));
      } else {
        const warnings = result.warnings.filter(warning => warning !==
          'Saved reporting PDF columns are evidence only, not a confirmed course delivery list. Changes after the audit sync are not checked.');
        const hasFields = result.groups.some(group => group.fields.length);
        if (warnings.length && !hasFields) {
          warnings.forEach(warning => outlineEvidence.append(el('p', warning, { role: 'alert' })));
        } else if (warnings.length) {
          const notices = el('details');
          notices.append(el('summary', 'Reporting evidence needs review'));
          warnings.forEach(warning => notices.append(el('p', warning, { class: 'library-muted' })));
          outlineEvidence.append(notices);
        }
        if (!hasFields) {
          outlineEvidence.append(el('p', 'No SLOs can be confirmed from the saved evidence for this class and period.'));
        }
        result.groups.filter(group => group.fields.length).forEach(group => {
          outlineEvidence.append(el('h6', group.teacher + ' (' + group.staffCode + ') · ' +
            (group.terms.length === 1 ? 'Term ' : 'Terms ') + group.terms.join(', ')));
          const list = el('ul');
          group.fields.forEach(field => list.append(el('li', field.label)));
          outlineEvidence.append(list);
        });
      }
    } catch (error) {
      if (request !== evidenceRequestNumber) return;
      outlineEvidence.replaceChildren(el('p', 'Course evidence unavailable: ' + error.message, { role: 'alert' }));
    }
  }
  function timeAllocation(course) {
    const area = selected();
    if (!course || area?.id !== 'technology') return 'Not linked yet';
    const bands = new Set(course.yearLevels.map(level => level <= 8 ? 'junior' : level <= 10 ? 'middle' : 'senior'));
    if (bands.size > 1) return 'Not confirmed (mixed year groups)';
    if (!bands.size) return yearGroups ? 'Not confirmed (year-group evidence incomplete)' : 'Not confirmed';
    return { junior: '1 term', middle: '1 semester (2 terms)', senior: 'Full year' }[[...bands][0]];
  }
  function roomLabel(details) {
    const rooms = [...details.rooms].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!rooms.length) return details.available ? 'Not confirmed' : 'Details unavailable';
    const suffix = !details.available ? ' (some details unavailable)' :
      details.unconfirmed ? ' (some rooms not confirmed)' : '';
    return rooms.join(', ') + suffix;
  }
  function showOutlineRooms(course) {
    if (!course) {
      outlineRoom.textContent = 'Not confirmed';
      return;
    }
    const periods = [...course.timetablePeriods].sort(([a], [b]) => a === null ? -1 : b === null ? 1 : a - b);
    outlineRoom.textContent = periods.map(([term, source]) => {
      const combined = { rooms: new Set(), available: source.available, unconfirmed: false };
      for (const detail of source.roomDetails.values()) {
        detail.rooms.forEach(room => combined.rooms.add(room));
        combined.available = combined.available && detail.available;
        combined.unconfirmed = combined.unconfirmed || detail.unconfirmed;
      }
      const label = roomLabel(combined);
      return periods.length === 1 ? label : (term === null ? 'Current timetable' : 'Term ' + term) + ': ' + label;
    }).join('; ');
  }
  function showOutlinePeriods(course) {
    outlinePeriods.replaceChildren();
    if (!course) {
      outlinePeriods.append(el('p', 'Select a course to see its timetable periods.'));
      return;
    }
    const bands = new Set(course.yearLevels.map(level => level <= 8 ? 'junior' : level <= 10 ? 'middle' : 'senior'));
    if (selected()?.id === 'technology' && bands.size === 1) {
      const expected = { junior: 2, middle: 3, senior: 4 }[[...bands][0]];
      outlinePeriods.append(el('p', 'Usual allocation: ' + expected + ' periods per week.'));
    }
    const days = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday' };
    for (const [term, source] of [...course.timetablePeriods].sort(([a], [b]) => a === null ? -1 : b === null ? 1 : a - b)) {
      const section = el('div', '', { class: 'course-period-term' });
      section.append(el('h5', term === null ? 'Current timetable' : 'Term ' + term));
      const slots = new Map();
      for (const slot of source.slots) {
        const [, day, period, part] = /^(mon|tue|wed|thu|fri)_p([1-5])(?:_([12]))?$/.exec(slot);
        const key = day + '_p' + period;
        if (!slots.has(key)) slots.set(key, { day, period, parts: new Set(), rooms: new Map() });
        if (part) slots.get(key).parts.add(part);
        slots.get(key).rooms.set(part || '', source.roomDetails.get(slot));
      }
      if (slots.size) {
        const list = el('ul', '', { class: 'course-period-grid' });
        const ordered = [...slots.values()].sort((a, b) =>
          Object.keys(days).indexOf(a.day) - Object.keys(days).indexOf(b.day) || Number(a.period) - Number(b.period));
        for (const slot of ordered) {
          const part = slot.parts.size === 1 ? ' (' + (slot.parts.has('1') ? 'first' : 'second') + ' slot)' : '';
          const card = el('li');
          card.append(el('strong', days[slot.day]), el('span', 'Period ' + slot.period + part));
          const roomDetails = [...slot.rooms.entries()].sort(([a], [b]) => a.localeCompare(b));
          const labels = roomDetails.map(([, detail]) => roomLabel(detail));
          if (labels.length > 1 && new Set(labels).size > 1) {
            roomDetails.forEach(([part, detail]) =>
              card.append(el('span', (part === '1' ? 'First' : 'Second') + ' slot: ' + roomLabel(detail))));
          } else {
            card.append(el('span', 'Room: ' + labels[0]));
          }
          list.append(card);
        }
        section.append(list);
      } else {
        section.append(el('p', source.available ? 'No teaching periods found in this timetable.' :
          'KAMAR period details are not available yet.'));
      }
      if (!source.available && slots.size) section.append(el('p', 'Some KAMAR period details are unavailable.'));
      outlinePeriods.append(section);
    }
  }
  function updateOutlineCourses(classes) {
    const area = selected();
    const evidence = yearGroups?.departments.find(item => item.id === area?.id);
    const classTerms = new Map();
    classes.forEach(item => {
      const matched = evidence?.classes.find(entry => entry.staffCode === item.staffCode && entry.classCode === item.classCode);
      item.sources.forEach(term => {
        const key = JSON.stringify([item.disciplineId, item.subject, item.course, item.classCode, term]);
        if (!classTerms.has(key)) classTerms.set(key, { ...item, term, yearLevels: new Set(), instructors: new Map(),
          slots: new Set(), slotsAvailable: true, roomDetails: new Map() });
        classTerms.get(key).instructors.set(item.staffCode, item.teacher);
        if (!item.timetableSlots) classTerms.get(key).slotsAvailable = false;
        else item.timetableSlots.filter(source => source.term === term).forEach(source => {
          const entry = classTerms.get(key);
          entry.slots.add(source.slot);
          if (!entry.roomDetails.has(source.slot)) {
            entry.roomDetails.set(source.slot, { rooms: new Set(), available: true, unconfirmed: false });
          }
          const details = entry.roomDetails.get(source.slot);
          if (source.rooms === undefined) details.available = false;
          else {
            source.rooms.forEach(room => details.rooms.add(room));
            details.unconfirmed = details.unconfirmed || source.roomUnconfirmed;
          }
        });
        const source = matched?.termYearLevels.find(entry => entry.term === term);
        source?.yearLevels.forEach(level => classTerms.get(key).yearLevels.add(level));
      });
    });
    const unique = new Map();
    for (const item of classTerms.values()) {
      const levels = [...item.yearLevels];
      const wanted = selectedYears();
      if (wanted.length && !levels.some(level => wanted.includes(level))) continue;
      const middle = levels.length && levels.every(level => level === 9 || level === 10);
      const senior = levels.length && levels.every(level => level >= 11 && level <= 13);
      const period = item.term === null ? 'Current timetable' :
        middle ? 'Semester ' + (item.term <= 2 ? '1' : '2') :
          senior ? 'Preserved terms' : 'Term ' + item.term;
      const id = JSON.stringify([item.disciplineId, item.subject, item.course, item.classCode, period]);
      if (!unique.has(id)) unique.set(id, { id, course: item.course, subject: item.subject, discipline: item.discipline,
        classCode: item.classCode, period, yearLevels: new Set(), terms: new Set(), instructors: new Map(),
        timetablePeriods: new Map() });
      levels.forEach(level => unique.get(id).yearLevels.add(level));
      if (item.term !== null) unique.get(id).terms.add(item.term);
      unique.get(id).timetablePeriods.set(item.term, { slots: item.slots, available: item.slotsAvailable,
        roomDetails: item.roomDetails });
      for (const [staffCode, name] of item.instructors) {
        if (!unique.get(id).instructors.has(staffCode)) {
          unique.get(id).instructors.set(staffCode, { name, staffCode, terms: new Set() });
        }
        if (item.term !== null) unique.get(id).instructors.get(staffCode).terms.add(item.term);
      }
    }
    outlineCourses = [...unique.values()].map(item => ({ ...item, yearLevels: [...item.yearLevels],
      instructors: [...item.instructors.values()].sort((a, b) => a.name.localeCompare(b.name) || a.staffCode.localeCompare(b.staffCode)),
      period: item.period === 'Preserved terms'
        ? 'Preserved ' + (item.terms.size === 1 ? 'Term ' : 'Terms ') + [...item.terms].sort((a, b) => a - b).join(', ')
        : item.period })).sort((a, b) =>
      a.course.localeCompare(b.course, undefined, { numeric: true }) ||
      a.subject.localeCompare(b.subject) || a.discipline.localeCompare(b.discipline) ||
      a.classCode.localeCompare(b.classCode, undefined, { numeric: true }) ||
      a.period.localeCompare(b.period, undefined, { numeric: true }));
    options(outlineCourse, outlineCourses.map(item => ({
      id: item.id, label: item.course + ' · ' + item.classCode + ' · ' + item.period + ' · ' + label(item.subject)
    })), outlineCourse.value, outlineCourses.length ? undefined : 'No courses available');
    showOutlineCourse();
  }
  function teachingStrands(id, classes) {
    const digital = id === 'digital_technologies';
    if (!digital && id !== 'wood_furniture') return null;
    const strands = (digital ? ['SeniorDTECH', 'MiddleDTECH', 'JuniorDTECH'] :
      ['SeniorFURN', 'MiddleWOOD', 'JuniorWOOD']).map(title => ({ title, classes: [] }));
    for (const item of classes) {
      const course = item.course.toUpperCase();
      const senior = digital ? /^(?:(?:11|12|13)?(?:DTECH|COMP)|DTONLINE)$/.test(course) :
        /^(?:11|12|13)FURN$/.test(course);
      const middle = digital ? /^(?:MDTECH|MPROG)(?:-S[12])?$/.test(course) : /^MWOOD(?:-S[12])?$/.test(course);
      strands[senior ? 0 : middle ? 1 : 2].classes.push(item);
    }
    return strands;
  }
  function classList(classes, showTeachers = false) {
    const list = el('ul');
    for (const [classCode, links] of groupBy(classes, 'classCode')) {
      const item = el('li');
      item.append(el('strong', classCode), el('small', 'Subject: ' + label(links[0].subject) + ' | Course: ' + links[0].course));
      if (showTeachers) item.append(el('small', 'Teachers: ' +
        [...new Set(links.map(link => link.teacher + ' (' + link.staffCode + ')'))].join(', ')));
      list.append(item);
    }
    return list;
  }
  function safeLink(value) {
    if (typeof value !== 'string' || !(/^(?:\/(?!\/)|https:\/\/)/.test(value))) return false;
    try {
      const url = new URL(value, 'https://learning-sites.invalid');
      return url.protocol === 'https:' && !url.username && !url.password;
    } catch { return false; }
  }
  function siteLink(title, url) {
    return el('a', title, { href: url.startsWith('/') ? (document.body.dataset.libraryCore || '') + url : url,
      target: '_blank', rel: 'noopener noreferrer' });
  }
  function render() {
    profile.replaceChildren();
    const area = selected();
    if (!area) {
      updateOutlineCourses([]);
      message('No shared departments are available. Review the department directory in Kamar Uploader.');
      return;
    }
    const classes = filteredClasses(area);
    updateOutlineCourses(outlineClasses(area));
    const card = el('section', '', { class: 'library-card', 'aria-label': 'Learning Area Profile' });
    card.append(el('h2', area.name + ' · Learning Area Profile'),
      el('p', area.leader ? (area.leader.acting ? 'Acting HoLA: ' : 'HoLA: ') + area.leader.name +
        ' · Reviewed ' + area.leader.reviewedOn : 'HoLA: Not confirmed in the reviewed department directory.'),
      el('p', 'Leadership is from the reviewed department directory. Classes are confirmed Student Tracker links for ' +
        data.year + '. Timetable links do not prove current enrolment.', { class: 'library-muted' }));
    area.warnings.forEach(warning => card.append(el('p', warning, { role: 'alert' })));
    card.append(el('h3', 'Who teaches what'));
    const teachers = area.teachers.filter(person => !discipline.value && !subject.value && !yearGroup.value ||
      classes.some(item => item.staffCode === person.staffCode));
    if (!teachers.length) card.append(el('p', 'No confirmed teachers match this selection.'));
    for (const [id, disciplineClasses] of groupBy(classes, 'disciplineId')) {
      const name = disciplineClasses[0].discipline;
      const family = el('section', '', { class: 'library-class-family', 'aria-label': name + ' teaching assignments' });
      family.append(el('h4', name));
      const strands = teachingStrands(id, disciplineClasses);
      const details = branch(strands ? 'Show strands and classes' : 'Show teachers and classes');
      const columns = el('div', '', { class: 'library-class-columns' });
      if (strands) {
        strands.forEach(strand => {
          const column = el('section', '', { class: 'library-class-column' });
          column.append(el('h5', strand.title), strand.classes.length ? classList(strand.classes, true) :
            el('p', 'No confirmed classes match this selection.'));
          columns.append(column);
        });
      } else {
        teachers.filter(person => disciplineClasses.some(item => item.staffCode === person.staffCode)).forEach(person => {
          const column = el('section', '', { class: 'library-class-column' });
          column.append(el('h5', person.name + ' (' + person.staffCode + ')'),
            classList(disciplineClasses.filter(item => item.staffCode === person.staffCode)));
          columns.append(column);
        });
      }
      details.append(columns); family.append(details); card.append(family);
    }
    const unlinked = teachers.filter(person => !classes.some(item => item.staffCode === person.staffCode));
    if (unlinked.length) {
      card.append(el('h4', 'Teachers without confirmed class links'));
      const list = el('ul');
      unlinked.forEach(person => list.append(el('li', person.name + ' (' + person.staffCode + ') - No confirmed class links')));
      card.append(list);
    }
    profile.append(card);
    const map = el('section', '', { class: 'library-card library-tree', 'aria-label': 'Curriculum map' });
    const root = branch('Curriculum map');
    root.append(el('p', 'Expand a discipline, subject and course to see the units actually listed in Learning Sites. ' +
      'Template placeholders are excluded. Learning Site content is current, not a historical snapshot. ' +
      'Course links use timetable evidence for ' + data.year + ', not proof of current enrolment.'));
    if (!classes.length) root.append(el('p', 'Class information unavailable for this selection. No courses have been confirmed.'));
    for (const [, disciplineClasses] of groupBy(classes, 'disciplineId')) {
      const disciplineNode = branch(disciplineClasses[0].discipline);
      for (const [subjectCode, subjectClasses] of groupBy(disciplineClasses, 'subject')) {
        const subjectNode = branch(label(subjectCode));
        for (const [courseCode, courseClasses] of groupBy(subjectClasses, 'course')) {
          const courseNode = branch(courseCode);
          const codes = [...new Set(courseClasses.flatMap(item => item.learningSiteCodes))].sort();
          if (!codes.length) courseNode.append(el('p', 'No matching Learning Site course found; units cannot be confirmed.'));
          for (const code of codes) {
            const site = data.learningSites.find(item => item.code === code);
            if (site.status === 'missing') {
              courseNode.append(el('p', 'Learning Site page not found for ' + code + '; units cannot be confirmed.'));
              continue;
            }
            const heading = el('h5', '', { class: 'library-unit-heading' });
            heading.append(siteLink('Learning Site: ' + code, site.path)); courseNode.append(heading);
            if (!site.units.length) courseNode.append(el('p', 'No units listed in Learning Sites.'));
            else {
              const list = el('ul', '', { class: 'library-units' });
              site.units.forEach(unit => {
                const item = el('li');
                item.append(unit.url ? siteLink(unit.title, unit.url) : el('strong', unit.title));
                if (unit.description && unit.description !== unit.title) item.append(el('p', unit.description));
                if (!unit.url) item.append(el('small', 'Resource link not loaded.', { class: 'library-muted' }));
                list.append(item);
              });
              courseNode.append(list);
            }
          }
          subjectNode.append(courseNode);
        }
        disciplineNode.append(subjectNode);
      }
      root.append(disciplineNode);
    }
    map.append(root); profile.append(map);
    message('Learning Area Profile loaded for ' + area.name + ' · ' + data.year + '.');
    renderSyncCards();
  }
  function sourceState(type, code) {
    const key = type + ':' + code;
    if (!syncSources.has(key)) syncSources.set(key, { loaded: false, loading: false, items: [], draftItems: [], preview: null });
    return syncSources.get(key);
  }
  function cloneItems(items) {
    return JSON.parse(JSON.stringify(items));
  }
  function syncMessage(value, failed = false) {
    syncStatus.textContent = value;
    syncStatus.setAttribute('role', failed ? 'alert' : 'status');
  }
  async function syncRequest(path, options = {}) {
    const response = await fetch(syncApi + path, { cache: 'no-store', credentials: 'same-origin', ...options });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Learning Sites Sync request failed.');
    return result;
  }
  function syncTargets(pattern) {
    const area = selected();
    if (!area) return [];
    const classes = filteredClasses(area);
    const codes = [...new Set(classes.flatMap(item => item.learningSiteCodes))]
      .filter(code => pattern.test(code) && data.learningSites.some(site => site.code === code && site.status === 'loaded'));
    return codes.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  }
  function renderSourceItems(list, type, state, refreshControls) {
    list.replaceChildren();
    state.draftItems.forEach((item, index) => {
      const row = el('li');
      const value = type === 'junior-units' ? item : item.number + ' - ' + item.title;
      row.append(el('span', value));
      const remove = el('button', 'Remove', { type: 'button', 'aria-label': 'Remove ' + value });
      remove.addEventListener('click', () => {
        state.draftItems.splice(index, 1);
        state.preview = null;
        renderSourceItems(list, type, state, refreshControls);
        refreshControls();
      });
      row.append(remove); list.append(row);
    });
    if (!state.draftItems.length) list.append(el('li', 'No source entries saved.'));
  }
  function createSyncCard(type, title, codes) {
    const card = el('section', '', { class: 'library-sync-card' });
    card.append(el('h3', title));
    if (!codes.length) {
      card.append(el('p', 'No mapped Learning Sites courses are available in this selection.'));
      return card;
    }

    const courseLabel = el('label', 'Learning Sites course');
    const courseSelect = el('select', '', { 'aria-label': title + ' Learning Sites course' });
    codes.forEach(code => courseSelect.append(el('option', code, { value: code })));
    courseLabel.append(courseSelect); card.append(courseLabel);
    const details = el('p', '', { class: 'library-muted' });
    card.append(details);
    let activeState;
    const body = el('div');
    card.append(body);
    const messageEl = el('p', '', { class: 'library-sync-message', role: 'status' });
    card.append(messageEl);
    const previewEl = el('div', '', { class: 'library-sync-preview', hidden: true });
    card.append(previewEl);
    const reviewLabel = el('label', 'I reviewed this preview and approve the merge.');
    const review = el('input', '', { type: 'checkbox' });
    reviewLabel.prepend(review);
    reviewLabel.hidden = true;
    card.append(reviewLabel);
    const saveButton = el('button', 'Save Library source', { type: 'button' });
    const previewButton = el('button', 'Preview changes', { type: 'button' });
    const syncButton = el('button', 'Sync to Learning Sites', { type: 'button', disabled: '' });
    const actions = el('div', '', { class: 'library-sync-actions' });
    actions.append(saveButton, previewButton, syncButton); card.append(actions);

    let unitInput, standardSelect, addStandardsButton, itemList;
    if (type === 'junior-units') {
      const unitLabel = el('label', 'Junior unit names (one per line)');
      unitInput = el('textarea', '', { 'aria-label': 'Junior unit names, one per line' });
      unitInput.placeholder = 'Enter only confirmed unit names.';
      unitLabel.append(unitInput); body.append(unitLabel);
    } else {
      const standardsLabel = el('label', 'Add standards from Teacher Planner · My Standards');
      standardSelect = el('select', '', { multiple: '', 'aria-label': 'Choose standards from My Standards' });
      standardSelect.size = Math.min(6, Math.max(syncStandards.length, 2));
      syncStandards.forEach(item => {
        standardSelect.append(el('option', item.number + ' - ' + item.title, { value: item.number }));
      });
      standardsLabel.append(standardSelect); body.append(standardsLabel);
      addStandardsButton = el('button', 'Add selected standards', { type: 'button' });
      body.append(addStandardsButton);
      itemList = el('ul', '', { class: 'library-sync-items' });
      body.append(el('label', 'Standards in this Library source'), itemList);
      if (!syncStandards.length) body.append(el('p', 'My Standards could not be loaded or is empty for this year.', { class: 'library-muted' }));
    }

    function currentCode() { return courseSelect.value; }
    function getState() { return activeState; }
    function changed() {
      const state = getState();
      return JSON.stringify(state?.items || []) !== JSON.stringify(state?.draftItems || []);
    }
    function refreshControls(updateInput = true) {
      const state = getState();
      if (!state?.loaded) {
        if (unitInput) unitInput.disabled = true;
        if (standardSelect) standardSelect.disabled = true;
        if (addStandardsButton) addStandardsButton.disabled = true;
        saveButton.disabled = true;
        previewButton.disabled = true;
        syncButton.disabled = true;
        return;
      }
      if (unitInput) unitInput.disabled = false;
      if (standardSelect) standardSelect.disabled = false;
      if (addStandardsButton) addStandardsButton.disabled = false;
      if (type === 'junior-units') {
        if (updateInput) unitInput.value = state.draftItems.join('\n');
      } else {
        renderSourceItems(itemList, type, state, refreshControls);
      }
      details.textContent = state.updatedAt ? 'Library source for ' + (state.sourceYear || 'unknown year') + ' last saved ' + new Intl.DateTimeFormat('en-NZ', {
        dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Auckland'
      }).format(new Date(state.updatedAt)) + '.' : 'No Library source saved yet.';
      saveButton.disabled = !changed();
      previewButton.disabled = changed() || !state.items.length;
      syncButton.disabled = !state.preview?.added?.length || !review.checked;
      if (!state.items.length && !messageEl.textContent) messageEl.textContent = 'Save source entries before previewing.';
    }
    function showPreview(result) {
      previewEl.replaceChildren();
      const course = result.courses?.[0];
      if (!course) throw new Error('No Learning Sites preview was returned.');
      previewEl.hidden = false;
      previewEl.append(el('strong', course.courseCode + ': ' + course.added.length + ' new entries'));
      if (course.added.length) {
        const addedList = el('ul');
        course.added.forEach(item => addedList.append(el('li', item)));
        previewEl.append(addedList);
      } else {
        previewEl.append(el('p', 'All source entries already exist in Learning Sites; nothing will be changed.'));
      }
      previewEl.append(el('p', course.current.length + ' current entries will be kept.'));
      reviewLabel.hidden = course.added.length === 0;
      review.checked = false;
      refreshControls();
    }
    async function loadSource() {
      const code = currentCode();
      activeState = sourceState(type, code);
      const state = activeState;
      if (state.loaded) {
        state.refresh = refreshControls;
        messageEl.textContent = '';
        previewEl.hidden = true;
        review.checked = false;
        refreshControls();
        return;
      }
      state.refresh = refreshControls;
      if (state.loading) return;
      state.loading = true;
      messageEl.textContent = 'Loading Library source…';
      refreshControls();
      try {
        const query = new URLSearchParams({ courseCode: code, type, year: year.value });
        const result = await syncRequest('source?' + query);
        state.items = cloneItems(result.items);
        state.draftItems = cloneItems(result.items);
        state.updatedAt = result.updatedAt;
        state.sourceYear = result.sourceYear;
        state.loaded = true;
        state.loading = false;
        state.preview = null;
        messageEl.textContent = '';
        state.refresh?.();
      } catch (error) {
        state.loading = false;
        messageEl.textContent = error.message;
        messageEl.setAttribute('role', 'alert');
      }
    }
    courseSelect.addEventListener('change', () => {
      previewEl.hidden = true;
      review.checked = false;
      loadSource();
    });
    if (unitInput) unitInput.addEventListener('input', () => {
      activeState.draftItems = unitInput.value.split('\n').map(value => value.trim()).filter(Boolean);
      activeState.preview = null;
      previewEl.hidden = true;
      reviewLabel.hidden = true;
      refreshControls(false);
    });
    if (addStandardsButton) addStandardsButton.addEventListener('click', () => {
      const selectedNumbers = [...standardSelect.selectedOptions].map(option => option.value);
      const chosen = syncStandards.filter(item => selectedNumbers.includes(item.number));
      for (const standard of chosen) {
        if (!activeState.draftItems.some(item => item.number === standard.number)) {
          activeState.draftItems.push({ number: standard.number, title: standard.title });
        }
      }
      activeState.preview = null;
      previewEl.hidden = true;
      reviewLabel.hidden = true;
      standardSelect.selectedIndex = -1;
      renderSourceItems(itemList, type, activeState, refreshControls);
      refreshControls();
    });
    saveButton.addEventListener('click', async () => {
      try {
        const result = await syncRequest('source', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ courseCode: currentCode(), type, year: Number(year.value), items: activeState.draftItems })
        });
        activeState.items = cloneItems(result.items);
        activeState.draftItems = cloneItems(result.items);
        activeState.updatedAt = new Date().toISOString();
        activeState.sourceYear = Number(year.value);
        activeState.preview = null;
        previewEl.hidden = true;
        review.checked = false;
        messageEl.textContent = 'Library source saved.';
        messageEl.setAttribute('role', 'status');
        refreshControls();
      } catch (error) {
        messageEl.textContent = error.message;
        messageEl.setAttribute('role', 'alert');
      }
    });
    previewButton.addEventListener('click', async () => {
      try {
        const result = await syncRequest('preview', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ courseCode: currentCode(), type, year: Number(year.value) })
        });
        activeState.preview = result.courses?.[0] || null;
        showPreview(result);
        messageEl.textContent = 'Preview ready. Existing Learning Sites entries will be kept.';
        messageEl.setAttribute('role', 'status');
      } catch (error) {
        activeState.preview = null;
        messageEl.textContent = error.message;
        messageEl.setAttribute('role', 'alert');
        refreshControls();
      }
    });
    review.addEventListener('change', refreshControls);
    syncButton.addEventListener('click', async () => {
      if (!review.checked || !activeState.preview?.added?.length) return;
      try {
        const result = await syncRequest('apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ courseCode: currentCode(), type, year: Number(year.value), confirm: true })
        });
        const added = result.courses?.[0]?.added?.length || 0;
        activeState.preview = null;
        messageEl.textContent = 'Synced ' + added + ' entries. HOD completion is recalculated from saved Learning Sites content.';
        messageEl.setAttribute('role', 'status');
        previewEl.hidden = true;
        review.checked = false;
        refreshControls();
      } catch (error) {
        messageEl.textContent = error.message;
        messageEl.setAttribute('role', 'alert');
        refreshControls();
      }
    });
    loadSource();
    return card;
  }
  function renderSyncCards() {
    if (!canSync || !data) return;
    syncCards.replaceChildren();
    const area = selected();
    if (!area) return;
    syncCards.append(
      createSyncCard('junior-units', 'Junior unit names', syncTargets(/^J/)),
      createSyncCard('senior-standards', 'Senior standards', syncTargets(/^(?:11|12|13)/))
    );
  }
  async function loadSyncAccess() {
    syncPanel.hidden = true;
    syncStatus.textContent = 'Checking Learning Sites access…';
    try {
      const access = await syncRequest('access');
      canSync = access.canSync === true;
      if (!canSync) return;
      syncPanel.hidden = false;
      syncStandards = [];
      try {
        const result = await syncRequest('standards?year=' + encodeURIComponent(year.value));
        syncStandards = Array.isArray(result.standards) ? result.standards : [];
        syncMessage(syncStandards.length
          ? 'Choose a course and prepare entries from its Library source.'
          : 'No standards are saved in My Standards for ' + year.value + '. Junior unit syncing remains available.');
      } catch (error) {
        syncMessage('My Standards unavailable: ' + error.message + ' Junior unit syncing remains available.', true);
      }
      renderSyncCards();
    } catch (error) {
      canSync = false;
      syncPanel.hidden = true;
      syncMessage('Learning Sites Sync access could not be checked: ' + error.message, true);
    }
  }
  function validData(value) {
    return value && value.year === Number(year.value) && text(value.notice) &&
      Array.isArray(value.learningSites) && new Set(value.learningSites.map(site => site?.code)).size === value.learningSites.length &&
      value.learningSites.every(site => site && text(site.code) && ['loaded', 'missing'].includes(site.status) &&
        (site.status === 'missing' ? site.path === null : safeLink(site.path)) &&
        Array.isArray(site.units) && (site.status !== 'missing' || !site.units.length) &&
        site.units.every(unit => unit && text(unit.title) && typeof unit.description === 'string' &&
          (unit.url === null || safeLink(unit.url)))) && Array.isArray(value.departments) &&
      new Set(value.departments.map(item => item?.id)).size === value.departments.length &&
      value.departments.every(area => area && text(area.id) && text(area.name) &&
        (area.leader === null || area.leader && text(area.leader.name) && text(area.leader.staffCode) &&
          text(area.leader.reviewedOn) && typeof area.leader.acting === 'boolean') &&
        Array.isArray(area.teachers) && area.teachers.every(person => person && text(person.name) && text(person.staffCode)) &&
        Array.isArray(area.warnings) && area.warnings.every(text) && Array.isArray(area.classes) &&
        area.classes.every(item => item && ['disciplineId', 'discipline', 'subject', 'course', 'classCode', 'teacher', 'staffCode']
          .every(key => text(item[key])) && area.teachers.some(person => person.staffCode === item.staffCode) &&
          Array.isArray(item.learningSiteCodes) && item.learningSiteCodes.every(code => value.learningSites.some(site => site.code === code)) &&
          Array.isArray(item.sources) && item.sources.length > 0 &&
          item.sources.every(term => term === null || Number.isInteger(term) && term >= 1 && term <= 4) &&
          (item.timetableSlots === undefined || Array.isArray(item.timetableSlots) &&
            new Set(item.timetableSlots.map(source => JSON.stringify([source?.term, source?.slot]))).size === item.timetableSlots.length &&
            item.timetableSlots.every(source => source && item.sources.includes(source.term) &&
              typeof source.slot === 'string' && /^(?:mon|tue|wed|thu|fri)_p(?:1_[12]|[2-5])$/.test(source.slot) &&
              (source.rooms === undefined && source.roomUnconfirmed === undefined ||
                Array.isArray(source.rooms) && new Set(source.rooms).size === source.rooms.length &&
                source.rooms.every(room => typeof room === 'string' && /^[A-Z0-9]+$/.test(room)) &&
                typeof source.roomUnconfirmed === 'boolean' && (source.rooms.length > 0 || source.roomUnconfirmed))))));
  }
  function validYearGroups(value) {
    return value && value.year === Number(year.value) &&
      Array.isArray(value.timetableTerms) && value.timetableTerms.length > 0 &&
      new Set(value.timetableTerms).size === value.timetableTerms.length &&
      value.timetableTerms.every(term => term === null || Number.isInteger(term) && term >= 1 && term <= 4) &&
      Array.isArray(value.departments) && new Set(value.departments.map(item => item?.id)).size === value.departments.length &&
      value.departments.every(area => area && text(area.id) && Array.isArray(area.classes) &&
        new Set(area.classes.map(item => JSON.stringify([item?.staffCode, item?.classCode]))).size === area.classes.length &&
        area.classes.every(item => item && text(item.staffCode) && text(item.classCode) && Array.isArray(item.yearLevels) &&
          new Set(item.yearLevels).size === item.yearLevels.length &&
          item.yearLevels.every(level => Number.isInteger(level) && level >= 7 && level <= 13) &&
          Array.isArray(item.termYearLevels) && new Set(item.termYearLevels.map(entry => entry?.term)).size === item.termYearLevels.length &&
          item.termYearLevels.every(entry => entry && value.timetableTerms.includes(entry.term) && Array.isArray(entry.yearLevels) &&
            entry.yearLevels.length > 0 && new Set(entry.yearLevels).size === entry.yearLevels.length &&
            entry.yearLevels.every(level => item.yearLevels.includes(level))) &&
          item.yearLevels.every(level => item.termYearLevels.some(entry => entry.yearLevels.includes(level))))) &&
      value.departments.length === data.departments.length && data.departments.every(area => {
        const evidence = value.departments.find(item => item.id === area.id);
        const keys = new Set(area.classes.map(item => JSON.stringify([item.staffCode, item.classCode])));
        return evidence && evidence.classes.length === keys.size && evidence.classes.every(item =>
          keys.has(JSON.stringify([item.staffCode, item.classCode])) && item.termYearLevels.every(entry =>
            area.classes.some(link => link.staffCode === item.staffCode && link.classCode === item.classCode &&
              link.sources.includes(entry.term))));
      });
  }
  async function loadYearGroups(request) {
    try {
      const response = await fetch(document.body.dataset.libraryApi + 'year-groups?year=' + encodeURIComponent(year.value),
        { cache: 'no-store' });
      const result = await response.json();
      if (request !== requestNumber) return;
      if (!response.ok) throw new Error(result.error || 'Year-group evidence could not be loaded.');
      if (!validYearGroups(result)) throw new Error('Year-group evidence is incomplete or invalid. Ask an administrator to check Global Control.');
      yearGroups = result;
      if (selected()) updateOutlineCourses(outlineClasses(selected()));
      yearGroup.disabled = false;
      const sources = [];
      if (result.timetableTerms.includes(null)) sources.push('current timetable');
      const terms = result.timetableTerms.filter(term => term !== null).sort((a, b) => a - b);
      if (terms.length) sources.push('preserved ' + (terms.length === 1 ? 'Term ' : 'Terms ') + terms.join(', '));
      const missing = [1, 2, 3, 4].filter(term => !terms.includes(term));
      yearGroupStatus.textContent = 'Year groups use KAMAR ' + sources.join(' and ') + ' evidence, not proof of enrolment. ' +
        (missing.length ? 'No preserved timetable for ' + (missing.length === 1 ? 'Term ' : 'Terms ') + missing.join(', ') + '. ' : '') +
        'Classes without matching year evidence are excluded when a year group is selected.';
      yearGroupStatus.setAttribute('role', 'status');
    } catch (error) {
      if (request !== requestNumber) return;
      yearGroupStatus.textContent = 'Year-group filter unavailable: ' + error.message;
      yearGroupStatus.setAttribute('role', 'alert');
    }
  }
  async function load() {
    const request = ++requestNumber;
    const previous = department.value;
    data = undefined; profile.replaceChildren();
    yearGroups = undefined;
    yearGroup.value = '';
    yearGroup.disabled = true;
    yearGroupStatus.textContent = 'Loading year-group evidence...';
    yearGroupStatus.setAttribute('role', 'status');
    updateOutlineCourses([]);
    outlineStatus.textContent = 'Loading courses...';
    canSync = false;
    syncPanel.hidden = true;
    [department, discipline, subject].forEach(select => { select.disabled = true; });
    if (!/^(?:20\d\d|2100)$/.test(year.value)) {
      outlineStatus.textContent = 'Choose a valid school year to load courses.';
      yearGroupStatus.textContent = 'Choose a valid school year to load year-group evidence.';
      message('Choose a school year from 2000 to 2100.', true);
      return;
    }
    message('Loading Learning Area Profiles...');
    try {
      const response = await fetch(document.body.dataset.libraryApi + 'learning-areas?year=' + encodeURIComponent(year.value),
        { cache: 'no-store' });
      const result = await response.json();
      if (request !== requestNumber) return;
      if (!response.ok) throw new Error(result.error || 'Learning Area Profiles could not be loaded.');
      if (!validData(result)) throw new Error('Learning Area Profile data is incomplete or invalid. Ask an administrator to check Global Control.');
      data = result;
      options(department, data.departments.map(item => ({ id: item.id, label: item.name })),
        previous || data.departments.find(item => item.name === 'Technology')?.id);
      updateFilters(true);
      loadYearGroups(request);
      await loadSyncAccess();
    } catch (error) {
      if (request === requestNumber) {
        outlineStatus.textContent = 'Courses unavailable. Check the profile message above and retry.';
        yearGroupStatus.textContent = 'Year-group evidence unavailable. Check the profile message above and retry.';
        yearGroupStatus.setAttribute('role', 'alert');
        message('Learning Area Profiles unavailable: ' + error.message, true);
      }
    }
  }
  outlineCourse.addEventListener('change', showOutlineCourse);
  outlinePrevious.addEventListener('click', () => {
    const index = outlineCourses.findIndex(item => item.id === outlineCourse.value);
    if (index > 0) { outlineCourse.value = outlineCourses[index - 1].id; showOutlineCourse(); }
  });
  outlineNext.addEventListener('click', () => {
    const index = outlineCourses.findIndex(item => item.id === outlineCourse.value);
    if (index >= 0 && index < outlineCourses.length - 1) {
      outlineCourse.value = outlineCourses[index + 1].id; showOutlineCourse();
    }
  });
  form.addEventListener('submit', event => { event.preventDefault(); load(); });
  year.addEventListener('change', load);
  department.addEventListener('change', () => updateFilters(true));
  discipline.addEventListener('change', () => updateFilters());
  subject.addEventListener('change', render);
  yearGroup.addEventListener('change', () => updateFilters());
  load();
})();
