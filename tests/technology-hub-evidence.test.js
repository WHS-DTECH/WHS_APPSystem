const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createTechnologyHubEvidence, inputSchema, outputSchema, placement } = require('../src/technologyHubEvidence');

const user = { id: 'owner', email: 'teacher@westlandhigh.school.nz', is_active: true, roles: ['Teacher'] };
const env = { APP_BASE_URL: 'https://school.example', DTECH_EVIDENCE_APP_URL: 'https://dtech.example',
  TECHNOLOGY_EVIDENCE_BRIDGE_KEY: 'a'.repeat(43) };
const capabilities = { activityRecords: true, resources: false, actualActivityDates: false,
  historical: false, termFiltering: false, classFiltering: false };
function fixture() {
  const state = { allow: true, queries: [], rows: [], total: 0 };
  const query = async (sql, params) => {
    assert.match(sql, /^SELECT /);
    assert.doesNotMatch(sql, /\b(?:INSERT|UPDATE|DELETE|ALTER|CREATE)\b/i);
    assert.doesNotMatch(sql, /student_name|student_email|partner_student|instructions|image_url|pdf_data/i);
    state.queries.push({ sql, params });
    return { rows: sql.includes('count(*)') ? [{ total: state.total }] : state.rows };
  };
  const data = createTechnologyHubEvidence({ env, dbQuery: query, foodQuery: query,
    getUser: async () => state.allow ? user : undefined });
  return { data, state };
}
test('FOOD booking dates remain planned, with no fabricated completion or event month', async () => {
  const { data, state } = fixture();
  state.total = 1;
  state.rows = [{ source_id: '42', title: 'Pikelets', class_name: '9FOOD', booking_date: '2026-03-05', period: '2',
    partner_student_name: 'Never return', raw_submission: 'private' }];
  const result = outputSchema.parse(await data.read(user.id, { hub: 'FOOD', year: 2026 }));
  const row = result.records[0];
  assert.equal(row.plannedDate, '2026-03-05');
  assert.equal(row.activityDate, null);
  assert.equal(row.kind, 'planned-activity');
  assert.equal(row.placement.bucket, 'Undated');
  assert.equal(row.classCode, '9FOOD');
  assert.match(row.url, /\?booking_id=42$/);
  assert.equal(result.capabilities.actualActivityDates, false);
  assert.deepEqual(result.dateFilterBasis, ['plannedDate']);
  assert.doesNotMatch(JSON.stringify(result), /Never return|private|raw_submission|partner_student/);
  assert.deepEqual(state.queries[0].params, ['2026-01-01', '2027-01-01']);
  assert.match(state.queries[0].sql, /booking_date >= \$1 AND booking_date < \$2\b/);
});
test('recipe and Sewing/Workshop resources never imply work occurred in the requested year', async () => {
  for (const hub of ['FOOD', 'SEWING', 'WORKSHOP']) {
    const { data, state } = fixture();
    state.rows = [{ source_id: '1', title: 'Teaching resource', year_level: 'Year 9' }];
    state.total = 1;
    const result = await data.read(user.id, { hub, year: 2027, view: 'resources' });
    assert.equal(result.records[0].kind, 'teaching-resource');
    assert.equal(result.records[0].activityDate, null);
    assert.equal(result.records[0].term, null);
    assert.equal(result.availability, 'partial');
    assert.match(result.warnings.join(' '), /not applied.*not evidence/);
    assert.equal(result.capabilities.activityRecords, false);
  }
});
test('unsupported filters are explicit and cannot look like empty successful terms', async () => {
  const { data, state } = fixture();
  const result = await data.read(user.id, { hub: 'FOOD', year: 2026, term: 2 });
  assert.equal(result.availability, 'unavailable');
  assert.equal(result.records, null);
  assert.match(result.warnings.join(' '), /term filter cannot be applied/);
  assert.equal(state.queries.length, 0);
  const sewing = await data.read(user.id, { hub: 'SEWING', year: 2026, class: '9TEXT' });
  assert.equal(sewing.records, null);
  assert.match(sewing.warnings.join(' '), /class filter cannot be applied/);
});
test('permissions are rechecked before queries, including an out-of-scope HUB', async () => {
  let queries = 0;
  const data = createTechnologyHubEvidence({ env,
    getUser: async (id, hub) => hub === 'food-room' ? user : undefined,
    foodQuery: async () => { queries++; return { rows: [{ total: 0 }] }; } });
  assert.ok(await data.authorizeUser(user.id));
  await assert.rejects(() => data.read(user.id, { hub: 'SEWING', year: 2026 }), /authorised school staff/);
  assert.equal(queries, 0);
  const { data: revocable, state } = fixture();
  state.allow = false;
  await assert.rejects(() => revocable.read(user.id, { hub: 'FOOD', year: 2026 }), /authorised school staff/);
  assert.equal(state.queries.length, 0);
});
test('resource pagination uses stable source IDs, deterministic ordering and exact filters', async () => {
  const { data, state } = fixture();
  state.total = 3;
  state.rows = [{ source_id: 'worksheet:1', title: 'Cabinet', year_level: 'Year 11', subject_stream: 'WOOD/FURN' }];
  const first = await data.read(user.id, { hub: 'WORKSHOP', year: 2026, limit: 1, discipline: 'WOOD/FURN' });
  assert.equal(first.pagination.hasMore, true);
  assert.equal(first.records[0].discipline, 'WOOD/FURN');
  assert.match(state.queries[1].sql, /ORDER BY source_id COLLATE "C" LIMIT/);
  assert.deepEqual(state.queries[1].params, ['WOOD/FURN', 1, 0]);
  const second = await data.read(user.id, { hub: 'WORKSHOP', year: 2027, offset: 1, limit: 1 });
  assert.equal(first.records[0].id, second.records[0].id);
  assert.match(first.records[0].url, /\/worksheets\/1\/file$/);
});
test('DTECH signs the exact requester/query and never turns review or submission time into activity time', async () => {
  const source = { source: 'DTECH-HUB', availability: 'partial', capabilities, dateFilterBasis: ['reviewedAt'],
    warnings: ['Only retained source state is available.'], pagination: { offset: 0, limit: 50, total: 1, hasMore: false },
    records: [{ id: 'review:kit-a:0', kind: 'teacher-reviewed-outcome', title: 'Reviewed activity', classCode: null,
      yearGroup: null, discipline: 'DTECH', status: 'Teacher reviewed', summary: '2 confirmed document checks.',
      term: null, activityDate: null, plannedDate: null, submittedAt: '2026-08-03T01:00:00Z',
      reviewedAt: '2026-08-04T01:00:00Z', submissionRange: null, counts: [{ status: 'confirmed', count: 2 }],
      url: 'https://dtech.example/practical-skills/teacher-results.html?kit=kit-a' }] };
  const data = createTechnologyHubEvidence({ env, getUser: async () => user,
    fetcher: async (url, options) => {
      assert.equal(url, env.DTECH_EVIDENCE_APP_URL + '/integrations/mcp/technology-evidence');
      const body = JSON.parse(options.body);
      assert.equal(body.email, user.email);
      assert.equal(body.kind, 'reviews');
      assert.equal(body.year, 2026);
      const digest = crypto.createHash('sha256').update(options.body).digest('base64url');
      assert.equal(options.headers['x-whs-mcp-digest'], digest);
      assert.equal(options.headers['x-whs-mcp-signature'], crypto.createHmac('sha256', env.TECHNOLOGY_EVIDENCE_BRIDGE_KEY)
        .update(options.headers['x-whs-mcp-time'] + '\nPOST\n/integrations/mcp/technology-evidence\n' + digest).digest('base64url'));
      assert.equal(options.redirect, 'error');
      return new Response(JSON.stringify(source));
    } });
  const result = await data.read(user.id, { hub: 'DTECH', year: 2026, view: 'reviews' });
  assert.equal(result.records[0].activityDate, null);
  assert.equal(result.records[0].placement.bucket, 'Undated');
  assert.equal(result.records[0].reviewedAt, source.records[0].reviewedAt);
  source.records[0].url += '&student=private';
  const rejected = await data.read(user.id, { hub: 'DTECH', year: 2026 });
  assert.equal(rejected.availability, 'unavailable');
  assert.equal(rejected.records, null);
  source.records[0].url = 'https://unexpected@dtech.example/teacher-student-work.html';
  assert.equal((await data.read(user.id, { hub: 'DTECH', year: 2026 })).availability, 'unavailable');
});
test('source failures, missing bridge configuration and malformed inputs stay explicit', async () => {
  const data = createTechnologyHubEvidence({ env, getUser: async () => user,
    foodQuery: async () => { throw Object.assign(new Error('private database details'), { code: '08006' }); } });
  const result = await data.read(user.id, { hub: 'FOOD', year: 2026 });
  assert.equal(result.availability, 'unavailable');
  assert.equal(result.records, null);
  assert.doesNotMatch(JSON.stringify(result), /private database details/);
  const noBridge = createTechnologyHubEvidence({ env: {}, getUser: async () => user });
  const missing = await noBridge.read(user.id, { hub: 'DTECH', year: 2026 });
  assert.match(missing.warnings[0], /not configured/);
  assert.equal(inputSchema.safeParse({ hub: 'FOOD', year: 2026, studentEmail: user.email }).success, false);
  assert.equal(inputSchema.safeParse({ hub: 'FOOD', year: 2026, limit: 101 }).success, false);
});
test('event placement uses only actual dates or recorded activity terms', () => {
  assert.deepEqual(placement({ kind: 'completed-activity', activityDate: '2026-03-04', term: 1 }),
    { bucket: 'Month', month: 3, term: 1, needsChecking: [] });
  assert.equal(placement({ kind: 'teacher-reviewed-outcome', term: 2 }).bucket, 'Term');
  assert.equal(placement({ kind: 'planned-activity', term: 2 }).bucket, 'Undated');
  assert.equal(placement({ kind: 'recorded-submission', submittedAt: '2026-03-04T00:00:00Z' }).bucket, 'Undated');
});
