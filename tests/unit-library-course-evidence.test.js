const test = require('node:test');
const assert = require('node:assert/strict');
const { createUnitLibraryCourseEvidence } = require('../src/unitLibraryCourseEvidence');

const user = { id: 'user-id', roles: ['Teacher'] };
const departmentId = 'c024dfee-5bc5-491c-b3ab-d57fd306a530';
function fixture(band = 'senior') {
  const course = band === 'senior' ? '11DTECH' : 'MFOOD';
  const classCode = band === 'senior' ? '11DTECH' : '81A-MFOOD';
  const level = band === 'senior' ? 11 : 9;
  const input = { year: 2026, area: 'technology', course, classCode, terms: [1], band };
  const link = { course, classCode, staffCode: 'RR', teacher: 'Example Teacher', sources: [1] };
  const state = { allowed: true, manageable: true, queries: [], rosterCalls: 0 };
  const tracker = {
    learningAreas: async (who, options) => options.includeYearGroups
      ? { departments: [{ id: 'technology', classes: [{ staffCode: 'RR', classCode,
        termYearLevels: [{ term: 1, yearLevels: [level] }] }] }] }
      : { departments: [{ id: 'technology', classes: [link] }] },
    seniorAudit: async () => {
      state.rosterCalls++;
      return { departments: state.allowed ? [{ id: departmentId, name: 'Technology', courses: [course], unavailableClassCount: 0 }] : [] };
    },
    run: async () => ({ admin: false, departments: [{ id: departmentId, name: 'Technology', canManage: state.manageable,
      classLinks: [{ code: classCode, teacherName: 'Example Teacher' }] }] })
  };
  const service = createUnitLibraryCourseEvidence({ tracker, dbQuery: async () => {},
    getUser: async () => state.allowed ? user : null,
    env: { STUDENT_TRACKER_MCP_BRIDGE_KEY: 'A'.repeat(43), STUDENT_TRACKER_MCP_APP_URL: 'https://tracker.example.test' },
    assessmentQuery: async (sql, params) => {
      state.queries.push({ sql, params });
      return { rows: [{ completed_at: new Date('2026-11-23T00:00:00Z'),
        standards: [{ number: '91901', version: '2', kind: 'achievement', external: true }] }] };
    },
    fetcher: async (url, options) => {
      state.bridge = { url, input: JSON.parse(options.body), headers: options.headers };
      if (state.revokeDuringRead) state.allowed = false;
      if (state.bridgeResult) return { ok: true, json: async () => state.bridgeResult };
      return { ok: true, json: async () => ({ available: true, syncedAt: '2026-11-23T00:00:00.000Z',
        groups: [{ teacher: 'Example Teacher', staffCode: 'RR', terms: [1],
          fields: [{ key: 'G.MFOOD01.26', label: 'G.MFOOD01.26 - Example SLO' }] }], warnings: ['Saved evidence.'] }) };
    }
  });
  return { service, state, input, link };
}

test('senior standards are filtered by authorised exact course and never query counts or private records', async () => {
  const { service, state, input } = fixture();
  const result = await service.read(user, input);
  assert.equal(result.kind, 'standards');
  assert.deepEqual(result.standards, [{ number: '91901', version: '2', kind: 'achievement', external: true }]);
  assert.equal(state.rosterCalls, 2);
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(state.queries[0].params, [2026, departmentId, '11DTECH']);
  assert.doesNotMatch(state.queries[0].sql, /assessment_records|entry->'students'|entry->'enrolled'|entry->'published'/i);
});

test('source permissions and exact linked course and year group are required', async () => {
  const { service, state, input, link } = fixture();
  state.allowed = false;
  await assert.rejects(service.read(user, input), { status: 403 });
  assert.equal(state.queries.length, 0);
  state.allowed = true;
  await assert.rejects(service.read(user, { ...input, course: '12DTECH' }), { status: 409 });
  await assert.rejects(service.read(user, { ...input, band: 'middle' }), { status: 409 });
  link.sources.push(2);
  await assert.rejects(service.read(user, { ...input, terms: [1, 2] }), { status: 409 });
  link.sources = [2];
  await assert.rejects(service.read(user, input), { status: 409 });
});

test('SLO bridge needs current source access and verified department management', async () => {
  const { service, state, input } = fixture('middle');
  state.manageable = false;
  await assert.rejects(service.read(user, input), { status: 403 });
  assert.equal(state.bridge, undefined);
  state.manageable = true;
  const result = await service.read(user, input);
  assert.equal(result.kind, 'slos');
  assert.equal(result.groups[0].fields[0].label, 'G.MFOOD01.26 - Example SLO');
  assert.deepEqual(state.bridge.input, { departmentId, year: 2026, classCode: '81A-MFOOD',
    band: 'middle', terms: [1], staffCodes: ['RR'] });
  assert.equal(state.bridge.headers['x-whs-mcp-signature'].length, 43);
  assert.doesNotMatch(JSON.stringify(state.bridge.input), /student|grade/i);
  state.revokeDuringRead = true;
  await assert.rejects(service.read(user, input), { status: 403 });
});

test('SLO bridge rejects unexpected student data in the source response', async () => {
  const { service, state, input } = fixture('middle');
  state.bridgeResult = { available: true, syncedAt: '2026-11-23T00:00:00.000Z', warnings: [],
    groups: [{ teacher: 'Example Teacher', staffCode: 'RR', terms: [1], fields: [], students: [{ name: 'Private' }] }] };
  await assert.rejects(service.read(user, input));
});
