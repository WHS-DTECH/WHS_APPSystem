const PDFDocument = require('pdfkit');

async function attendanceCleanupReport(year, counts) {
  const doc = new PDFDocument({ margin: 45 });
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.fontSize(18).text('Teacher Planner Attendance cleanup review');
  doc.fontSize(11).text(`Attendance year: ${year === null ? 'All years' : year}`);
  doc.moveDown().text('This counts-only summary is not a restorable backup. Cleanup is irreversible.');
  doc.text('For all teachers, marks, saved student lists, import history and Drive checkpoints are removed. Class tabs and their configuration remain.');
  doc.text('Other Planner modules, KAMAR, original Drive files and provider-managed backups are not removed. Attendance data may return after resuming.');
  doc.moveDown();
  for (const item of counts) {
    doc.text(item.label + ': ' + (item.years.length ? item.years.map(entry => entry.year + ': ' + entry.count).join(', ') : 'None'));
  }
  doc.end();
  return finished;
}

module.exports = { attendanceCleanupReport };
