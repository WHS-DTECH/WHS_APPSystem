'use strict';

window.renderInternationalParentReports = (list, reports) => {
  for (const report of reports) {
    const article = document.createElement('article');
    const heading = document.createElement('h3');
    const content = document.createElement('pre');
    const name = typeof report.studentName === 'string' && report.studentName ? report.studentName : 'Student';
    const month = typeof report.month === 'string' || typeof report.month === 'number' ? report.month : '';
    const year = typeof report.year === 'string' || typeof report.year === 'number' ? report.year : '';
    heading.textContent = [name, month, year].filter(Boolean).join(' - ');
    window.renderInternationalContentText(content,
      typeof report.report === 'string' ? report.report : 'Report content is unavailable.', { bold: true });
    article.append(heading, content);
    list.append(article);
  }
};
