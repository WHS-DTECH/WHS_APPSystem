'use strict';

window.renderInternationalParentStudents = (container, students) => {
  container.replaceChildren();
  for (const student of students) {
    const section = document.createElement('section');
    section.className = 'profile-panel';
    const heading = document.createElement('h3');
    heading.textContent = [student.first_name, student.last_name].filter(Boolean).join(' ') || 'Student';
    const email = document.createElement('p');
    email.textContent = `School email: ${student.school_email || 'Not recorded'}`;
    section.append(heading, email);
    if (!student.timetable) {
      const empty = document.createElement('p');
      empty.textContent = 'No current KAMAR timetable is available.';
      section.append(empty);
    } else {
      const timetable = document.createElement('div');
      timetable.className = 'parent-student-timetable';
      const table = document.createElement('table');
      const periods = [['p1_1', 'P1'], ['p1_2', 'P1 (2)'], ['p2', 'P2'], ['i', 'Interval'],
        ['p3', 'P3'], ['p4', 'P4'], ['l', 'Lunch'], ['p5', 'P5']];
      const head = document.createElement('thead');
      const headingRow = document.createElement('tr');
      for (const label of ['Day', ...periods.map(([, title]) => title)]) {
        const cell = document.createElement('th');
        cell.scope = 'col';
        cell.textContent = label;
        headingRow.append(cell);
      }
      head.append(headingRow);
      const body = document.createElement('tbody');
      for (const [day, title] of [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday']]) {
        const row = document.createElement('tr');
        const label = document.createElement('th');
        label.scope = 'row';
        label.textContent = title;
        row.append(label);
        for (const [period, periodTitle] of periods) {
          const cell = document.createElement('td');
          cell.dataset.period = periodTitle;
          cell.textContent = student.timetable[`${day}_${period}`] || '-';
          row.append(cell);
        }
        body.append(row);
      }
      table.append(head, body);
      timetable.append(table);
      section.append(timetable);
    }
    container.append(section);
  }
};
