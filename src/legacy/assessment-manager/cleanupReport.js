const PDFDocument = require('pdfkit');

async function cleanupReport(year, counts) {
  const doc = new PDFDocument({ margin: 45 });
  const chunks = [];
  const result = new Promise((resolve, reject) => {
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  doc.fontSize(18).text('Assessment Manager cleanup review');
  doc.fontSize(11).text(`Assessment year: ${year === null ? 'All years' : year}`);
  doc.moveDown().text('This summary is not a restorable backup. Review it before confirming irreversible deletion.');
  doc.text('Student marking records and audit snapshots are removed. Parent moderation records are retained; student details, evaluations and marking documents are cleared.');
  doc.text('Selected standards, the shared Resource Library, original Drive files and provider backups are not removed.');
  doc.moveDown();
  for (const item of counts) {
    doc.text(item.label + ': ' + (item.years.length ? item.years.map(entry => entry.year + ': ' + entry.count).join(', ') : 'None'));
  }
  doc.end();
  return result;
}

module.exports = { cleanupReport };
