function legacyReportFields(report) {
  return {
    name: typeof report.schuelerName === 'string' ? report.schuelerName : null,
    month: ['string', 'number'].includes(typeof report.monat) ? String(report.monat) : null,
    year: ['string', 'number'].includes(typeof report.jahr) ? String(report.jahr) : null,
    report: typeof report.report === 'string' ? report.report : null,
    submitted: report.abgegeben === true,
    reportedAt: Number.isSafeInteger(report.timestamp) ? report.timestamp : null
  };
}

module.exports = { legacyReportFields };
