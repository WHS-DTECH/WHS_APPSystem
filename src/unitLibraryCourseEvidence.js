const crypto = require('node:crypto');
const { Pool } = require('pg');
const { z } = require('zod');
const { normaliseDirectoryName } = require('./legacy/kamar-uploader/departments');

const PATH = '/integrations/unit-library/course-slos';
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const inputSchema = z.object({
  year: z.number().int().min(2000).max(2100),
  area: z.string().regex(/^[a-z0-9]{1,100}$/),
  course: z.string().regex(/^[A-Z0-9_-]{1,80}$/),
  classCode: z.string().regex(/^[A-Z0-9_-]{1,80}$/),
  terms: z.array(z.number().int().min(1).max(4).nullable()).min(1).max(5),
  band: z.enum(['junior', 'middle', 'senior'])
}).strict();
const sloSchema = z.object({
  available: z.boolean(), syncedAt: z.string().datetime().nullable(),
  groups: z.array(z.object({ teacher: z.string().max(200), staffCode: z.string().max(30),
    terms: z.array(z.number().int().min(1).max(4)),
    fields: z.array(z.object({ key: z.string().max(100), label: z.string().max(500) }).strict()).max(100)
  }).strict()).max(100),
  warnings: z.array(z.string().max(500)).max(30)
}).strict();
const standardSchema = z.object({ kind: z.enum(['achievement', 'unit']), number: z.string().regex(/^\d{1,20}$/),
  version: z.string().regex(/^\d{1,20}$/), external: z.boolean().nullable() }).strict();
const digest = value => crypto.createHash('sha256').update(value).digest('base64url');

function createUnitLibraryCourseEvidence({ tracker, dbQuery, env = process.env, assessmentQuery, getUser, fetcher = fetch }) {
  let pool;
  const query = assessmentQuery || ((...args) => {
    if (!pool) {
      const { databaseOptions } = require('./modules/assessmentManager');
      pool = new Pool(databaseOptions(env));
      pool.on('error', () => console.error('Unit Library assessment evidence database connection failed.'));
    }
    return pool.query(...args);
  });
  const userFor = getUser || ((id, key) => require('./moduleIdentity').authorisedModuleUser(id, key, dbQuery));
  async function sourceUser(id, key) {
    const user = await userFor(id, key);
    if (!user || !user.roles?.some(role => ['ADMIN', 'Teacher'].includes(role))) {
      throw fail('Access to the source system is required for this course evidence.', 403);
    }
    return user;
  }
  async function trackerScope(id, input, links) {
    const user = await sourceUser(id, 'whs-techstudent-tracker');
    const setup = await tracker.run(user, { action: 'setup', year: input.year });
    const matches = setup.departments.filter(item => normaliseDirectoryName(item.name) === input.area &&
      (setup.admin || item.canManage));
    if (matches.length !== 1) throw fail('Verified department Awards Audit access is required for these SLOs.', 403);
    if (!Array.isArray(matches[0].classLinks) || links.some(link => !matches[0].classLinks.some(item =>
      item.code === input.classCode && item.teacherName === link.teacher))) {
      throw fail('The Tracker teaching links changed. Reload the Library before viewing SLOs.', 409);
    }
    return matches[0];
  }
  async function assessmentScope(id, input) {
    const user = await sourceUser(id, 'whs-assessment-manager');
    const roster = await tracker.seniorAudit(user, { year: input.year, action: 'students-audit-roster' });
    const matches = roster.departments.filter(item => normaliseDirectoryName(item.name) === input.area &&
      item.courses.includes(input.course));
    if (matches.length !== 1) throw fail('Assessment Manager access to this department and course is required.', 403);
    return matches[0];
  }
  async function slos(input) {
    const key = env.STUDENT_TRACKER_MCP_BRIDGE_KEY;
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error('Student Tracker course evidence bridge key is not configured.');
    const origin = new URL(env.STUDENT_TRACKER_MCP_APP_URL);
    if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
      throw new Error('Student Tracker course evidence origin is invalid.');
    }
    const bytes = Buffer.from(JSON.stringify(input));
    const stamp = String(Date.now()), hash = digest(bytes);
    const signature = crypto.createHmac('sha256', key).update(stamp + '\nPOST\n' + PATH + '\n' + hash).digest('base64url');
    const response = await fetcher(origin.origin + PATH, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { 'Content-Type': 'application/json', 'x-whs-mcp-time': stamp,
        'x-whs-mcp-digest': hash, 'x-whs-mcp-signature': signature }, body: bytes });
    if (!response.ok) throw new Error('Student Tracker course evidence is unavailable.');
    return sloSchema.parse(await response.json());
  }
  async function read(user, raw) {
    const parsed = inputSchema.safeParse(raw);
    if (!parsed.success) throw fail('Choose a valid course and teaching period.');
    const input = parsed.data;
    if (new Set(input.terms).size !== input.terms.length) throw fail('Choose unique teaching periods.');
    const [profile, years] = await Promise.all([
      tracker.learningAreas(user, { year: input.year }),
      tracker.learningAreas(user, { year: input.year, includeYearGroups: true })
    ]);
    const area = profile.departments.find(item => item.id === input.area);
    const evidence = years.departments.find(item => item.id === input.area);
    const links = area?.classes.filter(item => item.course === input.course && item.classCode === input.classCode &&
      input.terms.some(term => item.sources.includes(term))) || [];
    if (!links.length || input.terms.some(term => !links.some(link => link.sources.includes(term)))) {
      throw fail('The selected course or period is no longer linked. Reload the Library.', 409);
    }
    if (input.terms.some(term => !links.some(link => link.sources.includes(term) &&
      evidence?.classes.some(item => item.staffCode === link.staffCode && item.classCode === input.classCode &&
        item.termYearLevels.some(entry => entry.term === term && entry.yearLevels.length))))) {
      throw fail('Year-group evidence is missing for a selected teaching period.', 409);
    }
    const levels = links.flatMap(link => {
      const match = evidence?.classes.find(item => item.staffCode === link.staffCode && item.classCode === input.classCode);
      return (match?.termYearLevels || []).filter(item => input.terms.includes(item.term)).flatMap(item => item.yearLevels);
    });
    const bands = new Set(levels.map(level => level <= 8 ? 'junior' : level <= 10 ? 'middle' : 'senior'));
    if (bands.size !== 1 || !bands.has(input.band)) throw fail('The course year group is not confirmed for this period.', 409);
    if (input.band === 'senior') {
      const department = await assessmentScope(user.id, input);
      const saved = (await query(`SELECT completed_at, COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'kind', entry->'kind', 'number', entry->'number', 'version', entry->'version', 'external', entry->'external'))
        FROM jsonb_array_elements(entries) entry WHERE entry->>'course'=$3), '[]'::jsonb) AS standards
        FROM students_audit_sync WHERE assessment_year=$1 AND department_id=$2`,
      [input.year, department.id, input.course])).rows[0];
      const checked = await assessmentScope(user.id, input);
      if (checked.id !== department.id || !checked.courses.includes(input.course)) throw fail('Department access changed; reload and retry.', 409);
      const standards = z.array(standardSchema).max(500).parse(saved ? saved.standards : []);
      return { kind: 'standards', available: Boolean(saved), syncedAt: saved ? new Date(saved.completed_at).toISOString() : null,
        standards, warnings: [
          'Saved Enrolment Summary evidence may be incomplete or out of date; it is not confirmation of course delivery.',
          'Not marked external does not confirm that a standard is internal.',
          ...(!saved ? ['No Enrolment Summary has been synced for this department and year.'] : []),
          ...(department.unavailableClassCount ? ['Some department class links are unavailable.'] : []),
          ...(standards.some(item => item.external === null) ? ['Some assessment types have not been verified; refresh the source audit.'] : [])
        ] };
    }
    if (input.terms.includes(null)) throw fail('A preserved teaching term is required to match reporting evidence.', 409);
    const department = await trackerScope(user.id, input, links);
    const staffCodes = [...new Set(links.map(link => link.staffCode))];
    const result = await slos({ departmentId: department.id, year: input.year, classCode: input.classCode,
      band: input.band, terms: input.terms, staffCodes });
    const checked = await trackerScope(user.id, input, links);
    if (department.id !== checked.id) throw fail('Department access changed; reload and retry.', 409);
    if (result.groups.some(group => !links.some(link => link.staffCode === group.staffCode && link.teacher === group.teacher) ||
      group.terms.some(term => !input.terms.includes(term)))) throw new Error('Invalid Student Tracker course evidence scope.');
    return { kind: 'slos', ...result };
  }
  return { read };
}

module.exports = { createUnitLibraryCourseEvidence };
