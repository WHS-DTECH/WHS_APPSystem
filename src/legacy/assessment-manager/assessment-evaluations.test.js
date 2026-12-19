const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const pdf = require('pdf-parse');
const { createAssessmentEvaluationsRouter } = require('./assessmentEvaluations');

const owner = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const privateOwner = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const records = [
  { owner_id: owner, year: 2026, content: { standardNumber: '92004', standardTitle: 'Digital', version: '2',
    department: 'Technology', internal: JSON.stringify({ evaluationName: 'Teacher', evaluationPosition: 'HoLA',
      evaluationDate: '2026-03-05', evaluationComments: 'M\u0101ori \u2014 first line\nSecond line', samples: [{ student: 'Private student' }] }) } },
  { owner_id: other, year: 2026, content: { standardNumber: '92005', department: 'Technology',
    internal: JSON.stringify({ evaluationComments: 'Other teacher evaluation' }) } },
  { owner_id: privateOwner, year: 2026, content: { standardNumber: '92006', department: 'Science',
    internal: JSON.stringify({ evaluationComments: 'Private evaluation' }) } },
  { owner_id: owner, year: 2025, content: { standardNumber: '92007', internal: '{}' } }
];
const settings = [
  { owner_id: owner, year: 2026, content: { selectedStandards: JSON.stringify([
    { number: '92004', version: '2', title: 'Digital' },
    { number: '92008', version: '1', title: 'Unevaluated' }]) } },
  { owner_id: other, year: 2026, content: { selectedStandards: JSON.stringify([{ number: '92009', title: 'Other setup' }]) } }
];

async function fixture(t, onRead = () => {}) {
  let scope = { all: false, departments: [] };
  const state = { user: { id: owner, roles: ['Teacher'] } };
  const app = express();
  app.use((req, res, next) => { req.user = state.user; next(); });
  app.use('/evaluations', createAssessmentEvaluationsRouter({
    query: async (sql, params) => {
      if (sql.includes('FROM assessment_records')) {
        assert.match(sql, /parent_record IS NULL/);
        assert.match(sql, /owner_id=\$1 OR \$3 OR lower\(btrim\(content->>'department'\)\)=ANY\(\$2::text\[\]\)/);
        onRead();
        return { rows: records.filter(row => row.year === params[3] && (row.owner_id === params[0] || params[2] ||
          params[1].includes((row.content.department || '').toLowerCase()))) };
      }
      assert.match(sql, /FROM assessment_settings/);
      return { rows: settings.filter(row => row.year === params[2] && (row.owner_id === params[0] || params[1])) };
    },
    loadModerationAccess: async () => scope
  }));
  app.use((error, req, res, next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { state, setScope: value => { scope = value; }, url: `http://127.0.0.1:${server.address().port}/evaluations` };
}

test('summary uses current moderation authority and includes accessible standards without evaluations', async t => {
  const f = await fixture(t);
  let response = await fetch(f.url + '/2026/summary');
  let result = await response.json();
  assert.deepEqual(result.records.map(item => item.standardNumber), ['92004', '92008']);
  assert.equal(result.records[1].evaluationComments, '');
  assert.doesNotMatch(JSON.stringify(result), /Private student|Private evaluation|owner_id/);
  f.setScope({ all: false, departments: ['Technology'] });
  result = await (await fetch(f.url + '/2026/summary')).json();
  assert.deepEqual(result.records.map(item => item.standardNumber), ['92004', '92005', '92008']);
  f.setScope({ all: false, departments: [] });
  result = await (await fetch(f.url + '/2026/summary')).json();
  assert.equal(result.records.some(item => item.standardNumber === '92005'), false);
  f.setScope({ all: true, departments: [] });
  assert.equal((await fetch(f.url + '/2026/summary')).status, 500);
  f.state.user.roles = ['ADMIN'];
  result = await (await fetch(f.url + '/2026/summary')).json();
  assert.deepEqual(result.records.map(item => item.standardNumber), ['92004', '92005', '92006', '92008', '92009']);
  assert.equal((await fetch(f.url + '/1999/summary')).status, 400);
  f.state.user.roles = ['Student'];
  assert.equal((await fetch(f.url + '/2026/summary')).status, 403);
  assert.equal((await fetch(f.url + '/2026/pdf')).status, 403);
});

test('a PDF is not returned when moderation access is revoked during the report', async t => {
  let f;
  f = await fixture(t, () => f.setScope({ all: false, departments: [] }));
  f.setScope({ all: false, departments: ['Technology'] });
  const response = await fetch(f.url + '/2026/pdf');
  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /access changed/);
});

test('PDF exports the same authorised details, including long and Unicode evaluation comments', async t => {
  const f = await fixture(t);
  const previous = records[0].content.internal;
  t.after(() => { records[0].content.internal = previous; });
  const internal = JSON.parse(previous);
  internal.evaluationComments += '\n' + 'Long evaluation text. '.repeat(130) + 'End of evaluation.';
  records[0].content.internal = JSON.stringify(internal);
  const response = await fetch(f.url + '/2026/pdf');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/pdf/);
  const parsed = await pdf(new Uint8Array(await response.arrayBuffer()), { version: 'v2.0.550' });
  assert.match(parsed.text, /92004/);
  assert.match(parsed.text, /92008/);
  assert.match(parsed.text, /M\u0101ori \u2014 first line\s+Second line/);
  assert.match(parsed.text, /End of\s+evaluation\./);
  assert.match(parsed.text, /Evaluator position: HoLA/);
  assert.doesNotMatch(parsed.text, /Private student|Private evaluation|92005/);
});

test('unsupported characters fail explicitly instead of producing an incomplete PDF', async t => {
  const f = await fixture(t);
  const previous = records[0].content.internal;
  t.after(() => { records[0].content.internal = previous; });
  records[0].content.internal = JSON.stringify({ evaluationComments: 'Test \u{1f9ea}' });
  const response = await fetch(f.url + '/2026/pdf');
  assert.equal(response.status, 422);
  assert.match((await response.json()).error, /characters the PDF cannot display/);
});
