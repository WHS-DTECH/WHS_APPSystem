const crypto = require('node:crypto');
const { z } = require('zod');
const { query: coreQuery } = require('./db');
const { authorisedModuleUser } = require('./moduleIdentity');
const { userHasHubPermission } = require('./hubRoles');

const HUBS = { DTECH: 'dtech-hub', FOOD: 'food-room', SEWING: 'sewing-hub', WORKSHOP: 'workshop' };
const BRIDGE_PATH = '/integrations/mcp/technology-evidence';
const inputSchema = z.object({
  hub: z.enum(['DTECH', 'FOOD', 'SEWING', 'WORKSHOP']),
  year: z.number().int().min(2000).max(2100),
  term: z.number().int().min(1).max(4).optional(),
  discipline: z.string().trim().min(1).max(40).optional(),
  class: z.string().trim().min(1).max(100).optional(),
  view: z.enum(['activities', 'resources', 'reviews', 'tracker']).default('activities'),
  offset: z.number().int().min(0).max(100000).default(0),
  limit: z.number().int().min(1).max(100).default(50)
}).strict();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value =>
  !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
const stamp = z.string().datetime({ offset: true });
const recordSchema = z.object({
  id: z.string().min(1), kind: z.enum(['teaching-resource', 'planned-activity', 'recorded-submission', 'tracker-summary',
    'teacher-reviewed-outcome', 'completed-activity']),
  title: z.string(), classCode: z.string().nullable(), yearGroup: z.string().nullable(),
  discipline: z.string().nullable(), status: z.string(), summary: z.string(),
  term: z.number().int().min(1).max(4).nullable(),
  activityDate: date.nullable(), plannedDate: date.nullable(), submittedAt: stamp.nullable(),
  reviewedAt: stamp.nullable(), submissionRange: z.object({ from: stamp, to: stamp }).strict().nullable(),
  counts: z.array(z.object({ status: z.string(), count: z.number().int().nonnegative() }).strict()),
  url: z.string().url()
}).strict();
const capabilitiesSchema = z.object({
  activityRecords: z.boolean(), resources: z.boolean(), actualActivityDates: z.boolean(),
  historical: z.boolean(), termFiltering: z.boolean(), classFiltering: z.boolean()
}).strict();
const bridgeSchema = z.object({
  source: z.string(), availability: z.enum(['available', 'partial', 'unavailable']),
  capabilities: capabilitiesSchema, dateFilterBasis: z.array(z.enum(['activityDate', 'plannedDate', 'submittedAt', 'reviewedAt', 'term'])), records: z.array(recordSchema).nullable(),
  pagination: z.object({ offset: z.number().int().nonnegative(), limit: z.number().int().positive(),
    total: z.number().int().nonnegative(), hasMore: z.boolean() }).strict().nullable(),
  warnings: z.array(z.string())
}).strict();
const placementSchema = z.object({
  bucket: z.enum(['Month', 'Term', 'Undated']), month: z.number().int().min(1).max(12).nullable(),
  term: z.number().int().min(1).max(4).nullable(), needsChecking: z.array(z.string())
}).strict();
const outputSchema = bridgeSchema.extend({
  retrievedAt: stamp, query: inputSchema, studentInformationExcluded: z.literal(true),
  records: z.array(recordSchema.extend({ placement: placementSchema }).strict()).nullable()
}).strict();
const emptyCapabilities = () => ({ activityRecords: false, resources: false, actualActivityDates: false,
  historical: false, termFiltering: false, classFiltering: false });
const unavailable = (source, warnings, capabilities = emptyCapabilities()) => ({
  source, availability: 'unavailable', capabilities, dateFilterBasis: [], records: null, pagination: null, warnings
});
function placement(record) {
  if (record.activityDate) return { bucket: 'Month', month: Number(record.activityDate.slice(5, 7)),
    term: record.term, needsChecking: [] };
  if (record.term && !['teaching-resource', 'planned-activity'].includes(record.kind)) {
    return { bucket: 'Term', month: null, term: record.term, needsChecking: ['Confirm the actual activity date.'] };
  }
  return { bucket: 'Undated', month: null, term: null,
    needsChecking: ['Confirm when the activity actually happened; resource, planned, submission and review dates are not activity dates.'] };
}
function baseRecord(id, title, url) {
  return { id, kind: 'teaching-resource', title, classCode: null, yearGroup: null, discipline: null,
    status: 'No completion status recorded', summary: '', term: null, activityDate: null,
    plannedDate: null, submittedAt: null, reviewedAt: null, submissionRange: null, counts: [], url };
}
function secureOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('An HTTPS application origin is required.');
  }
  return url.origin;
}

function createTechnologyHubEvidence({
  env = process.env, dbQuery = coreQuery, foodQuery, getUser, hasPermission, fetcher = fetch
} = {}) {
  const permission = hasPermission || ((user, hub, key) => userHasHubPermission(user, hub, key, dbQuery));
  async function access(id, hub) {
    let user;
    if (getUser) user = await getUser(id, HUBS[hub]);
    else {
      if (!await authorisedModuleUser(id, HUBS[hub], dbQuery)) return undefined;
      user = (await dbQuery(`SELECT u.id,u.email,u.is_active,
          COALESCE(array_agg(r.name) FILTER (WHERE r.name IS NOT NULL),'{}') AS roles
        FROM users u LEFT JOIN user_roles ur ON ur.user_id=u.id LEFT JOIN roles r ON r.id=ur.role_id
        WHERE u.id=$1 AND u.is_active=true GROUP BY u.id`, [id])).rows[0];
    }
    const domain = String(env.GOOGLE_HOSTED_DOMAIN || 'westlandhigh.school.nz').toLowerCase();
    if (!user || user.is_active === false || !String(user.email || '').toLowerCase().endsWith('@' + domain)) return undefined;
    const roles = hub === 'SEWING' ? ['ADMIN', 'Teacher', 'Lead Teacher'] : ['ADMIN', 'Teacher', 'Lead Teacher', 'Staff'];
    if (user.roles?.some(role => roles.includes(role))) return user;
    return await permission(user, HUBS[hub], 'teacher.view') ? user : undefined;
  }
  async function readDtech(user, args) {
    const key = env.TECHNOLOGY_EVIDENCE_BRIDGE_KEY;
    if (!/^[A-Za-z0-9_-]{43}$/.test(key || '') || !env.DTECH_EVIDENCE_APP_URL) {
      return unavailable('DTECH-HUB', ['The operational DTECH evidence bridge is not configured. Core legacy DTECH records are not a substitute.']);
    }
    const origin = secureOrigin(env.DTECH_EVIDENCE_APP_URL);
    if (args.view === 'resources') return unavailable('DTECH-HUB', ['Use the existing search_teaching_catalogue tool for teaching resources.']);
    const body = Buffer.from(JSON.stringify({ email: user.email.toLowerCase(), kind: args.view === 'tracker' ? 'tracker' : 'reviews',
      year: args.year, ...(args.term ? { term: args.term } : {}), ...(args.class ? { class: args.class } : {}),
      ...(args.discipline ? { discipline: args.discipline } : {}), offset: args.offset, limit: args.limit }));
    const time = String(Date.now()), digest = crypto.createHash('sha256').update(body).digest('base64url');
    const signature = crypto.createHmac('sha256', key).update(time + '\nPOST\n' + BRIDGE_PATH + '\n' + digest).digest('base64url');
    const response = await fetcher(origin + BRIDGE_PATH, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000), body,
      headers: { 'Content-Type': 'application/json', 'x-whs-mcp-time': time,
        'x-whs-mcp-digest': digest, 'x-whs-mcp-signature': signature }
    });
    if (!response.ok) return unavailable('DTECH-HUB', ['The operational DTECH source rejected or could not complete this authorised read (HTTP ' + response.status + ').']);
    if (!response.body) throw new Error('The evidence response is empty.');
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > 1024 * 1024) throw new Error('The evidence response exceeds its read limit.');
      chunks.push(Buffer.from(chunk));
    }
    const result = bridgeSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
    if (result.source !== 'DTECH-HUB') throw new Error('Unexpected DTECH evidence source.');
    for (const record of result.records || []) {
      const url = new URL(record.url);
      if (url.origin !== origin || url.username || url.password || !['/practical-skills/teacher-results.html', '/teacher-student-work.html',
        '/teacher-student-work-task.html'].includes(url.pathname) ||
        [...url.searchParams.keys()].some(key => !['kit', 'activity', 'activity_id', 'task', 'taskTopic'].includes(key)) || url.hash) {
        throw new Error('The evidence source returned an invalid staff-only link.');
      }
    }
    return result;
  }
  async function localRead(args) {
    const origin = secureOrigin(env.APP_BASE_URL || env.RENDER_EXTERNAL_URL);
    const source = args.hub === 'FOOD' ? 'FOOD-HUB' : args.hub === 'SEWING' ? 'Sewing HUB' : 'Workshop HUB';
    const capabilities = { ...emptyCapabilities(), resources: true,
      historical: args.hub === 'FOOD' && args.view !== 'resources', classFiltering: args.hub === 'FOOD' };
    const warnings = [args.hub === 'FOOD'
      ? 'This FOOD source records recipes and bookings/plans, not confirmed actual cooking or completion. A past booking is not proof of cooking.'
      : 'Only teaching resources were found. No teacher-facing practical/project completion record is available from this source.'];
    if (args.term) return unavailable(source, [...warnings, 'The source does not record an activity term; the term filter cannot be applied.'], capabilities);
    if (['reviews', 'tracker'].includes(args.view)) return unavailable(source,
      [...warnings, 'This source has no ' + args.view + ' view.'], capabilities);
    const resources = args.hub !== 'FOOD' || args.view === 'resources';
    if (resources && args.class) return unavailable(source, [...warnings, 'Teaching resources have no recorded class; the class filter cannot be applied.'], capabilities);
    if (resources) warnings.push('Publication year ' + args.year + ' is not applied to undated teaching resources; these are not evidence of teaching in that year.');
    if (args.discipline && args.hub === 'SEWING' && !['TEXT', 'TEXTILES', 'SEWING'].includes(args.discipline.toUpperCase())) {
      return unavailable(source, ['The requested discipline is not supported by Sewing HUB.'], capabilities);
    }
    if (args.discipline && args.hub === 'FOOD' && !['FOOD', 'HOSP', 'FOOD / HOSP', 'FOOD/HOSP'].includes(args.discipline.toUpperCase())) {
      return unavailable(source, ['The requested discipline is not supported by FOOD-HUB.'], capabilities);
    }
    let sql, params = [], execute = dbQuery;
    if (args.hub === 'FOOD') {
      execute = foodQuery || ((text, values) => require('./legacy/food-room/db').query(text, values));
      if (resources) {
        if (args.discipline) return unavailable(source,
          [...warnings, 'Recipes have no recorded FOOD/HOSP discipline; the discipline filter cannot be applied.'], capabilities);
        sql = "SELECT id::text AS source_id,name AS title FROM recipe_display";
      } else {
        params = [args.year + '-01-01', (args.year + 1) + '-01-01'];
        sql = `SELECT id::text AS source_id,recipe AS title,class_name,booking_date,period
          FROM bookings WHERE booking_date >= $1::date AND booking_date < $2::date`;
        if (args.class) { params.push(args.class); sql += ` AND class_name = $${params.length}`; }
        if (args.discipline && ['FOOD', 'HOSP'].includes(args.discipline.toUpperCase())) {
          params.push(args.discipline.toUpperCase());
          sql += ` AND position($${params.length} in upper(class_name)) > 0`;
        }
      }
    } else if (args.hub === 'SEWING') {
      sql = "SELECT id::text AS source_id,name AS title,year_level FROM activities WHERE hub_site='SEWING-HUB'";
    } else {
      sql = `SELECT 'activity:' || id::text AS source_id,activity_name AS title,year_level,subject_stream
        FROM uploaded_activities UNION ALL
        SELECT 'assessment:' || id::text,assessment_task_name,year_level,subject_stream FROM uploaded_assessment_tasks
        UNION ALL SELECT 'worksheet:' || id::text,worksheet_title,year_level,NULL FROM uploaded_worksheets
        UNION ALL SELECT 'lesson:' || id::text,lesson_note_title,year_level,NULL FROM uploaded_lesson_notes`;
      if (args.discipline) {
        params.push(args.discipline);
        sql = `SELECT * FROM (${sql}) resources WHERE lower(subject_stream)=lower($1)`;
        warnings.push('Workshop discipline filtering matches the recorded subject_stream exactly; no WOOD/FURN or DVC classification is guessed.');
      }
    }
    const countResult = await execute(`SELECT count(*)::int AS total FROM (${sql}) evidence_count`, params);
    const total = Number(countResult.rows[0].total);
    const rows = (await execute(`SELECT * FROM (${sql}) evidence_page ORDER BY source_id COLLATE "C" LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, args.limit, args.offset])).rows;
    const records = rows.map(row => {
      let url;
      if (args.hub === 'FOOD') url = resources
        ? origin + '/food-room/recipe_display.html?id=' + encodeURIComponent(row.source_id)
        : origin + '/food-room/browse_practicals.html?booking_id=' + encodeURIComponent(row.source_id);
      else if (args.hub === 'SEWING') url = origin + '/sewing-hub/activity_detail.html?id=' + encodeURIComponent(row.source_id);
      else if (/^(worksheet|lesson):\d+$/.test(row.source_id)) {
        const [type, id] = row.source_id.split(':');
        url = origin + '/workshop/api/' + (type === 'worksheet' ? 'worksheets' : 'lesson-notes') + '/' + id + '/file';
      } else url = origin + '/workshop/';
      const record = baseRecord(args.hub.toLowerCase() + ':' + (args.hub === 'FOOD' ? (resources ? 'recipe:' : 'booking:') : '') + row.source_id, row.title, url);
      record.yearGroup = row.year_level || null;
      record.discipline = args.hub === 'SEWING' ? 'TEXT' : row.subject_stream || null;
      if (args.hub === 'FOOD' && !resources) {
        record.kind = 'planned-activity';
        record.plannedDate = date.parse(typeof row.booking_date === 'string' ? row.booking_date.slice(0, 10) : row.booking_date.toISOString().slice(0, 10));
        record.status = String(row.period) === 'Planner' ? 'Planner entry; completion not recorded' : 'Booking; completion not recorded';
        record.summary = 'Scheduled practical only. Actual cooking date and completion require confirmation.';
        record.classCode = typeof row.class_name === 'string' && /^(?:\d{1,2}|J|M|S|VE|MM|SD|PI|SR|JTR|MTR)[A-Z0-9/_ -]*FOOD[A-Z0-9/_ -]*$|^\d{0,3}HOSP[A-Z0-9/_ -]*$/i.test(row.class_name)
          ? row.class_name : null;
      }
      return record;
    });
    if (args.hub === 'WORKSHOP' && rows.some(row => /^(activity|assessment):/.test(row.source_id))) {
      warnings.push('Workshop activity and assessment uploads have no record-specific staff view; their links open the Workshop hub for manual lookup.');
    }
    return { source, availability: 'partial', capabilities, dateFilterBasis: resources ? [] : ['plannedDate'],
      records, pagination: { offset: args.offset, limit: args.limit, total, hasMore: args.offset + rows.length < total }, warnings };
  }
  async function read(id, input) {
    const args = inputSchema.parse(input);
    const user = await access(id, args.hub);
    if (!user) throw new Error('Current authorised school staff access to the requested HUB is required.');
    let result;
    try {
      result = bridgeSchema.parse(await (args.hub === 'DTECH' ? readDtech(user, args) : localRead(args)));
      if (result.availability === 'unavailable') {
        if (result.records !== null || result.pagination !== null || !result.warnings.length) throw new Error('Invalid source failure response.');
      } else {
        const page = result.pagination;
        if (!result.records || !page || page.offset !== args.offset || page.limit !== args.limit ||
            result.records.length > args.limit || (result.records.length && args.offset + result.records.length > page.total) ||
            page.hasMore !== (page.offset + result.records.length < page.total)) throw new Error('Invalid evidence pagination.');
      }
    }
    catch (error) {
      console.error('[technology-hub-evidence] Read failed:', args.hub, error.code || error.name);
      result = unavailable(args.hub, ['The source could not be read or its response could not be verified. This is not evidence of a quiet term.']);
    }
    return outputSchema.parse({ ...result, retrievedAt: new Date().toISOString(), query: args,
      studentInformationExcluded: true, records: result.records?.map(record => ({ ...record, placement: placement(record) })) ?? null });
  }
  return { read, access, authorizeUser: async id => {
    for (const hub of Object.keys(HUBS)) { const user = await access(id, hub); if (user) return user; }
    return undefined;
  } };
}

module.exports = { createTechnologyHubEvidence, inputSchema, outputSchema, bridgeSchema, placement };
