const { createInternationalCalendarService, InternationalCalendarError } = require('./internationalCalendar');
const { createInternationalProgrammeCalendar } = require('./internationalProgrammeCalendar');

let calendar;
function getCalendar() {
  if (!calendar) calendar = createInternationalCalendarService();
  return calendar;
}

function enabled(env) {
  return env.INTERNATIONAL_GOOGLE_CALENDAR_ENABLED === 'true';
}

function fail(res, error) {
  console.error('[international-calendar] Calendar request failed.');
  const known = error instanceof InternationalCalendarError;
  return res.status(known ? error.status : 503).json({
    error: known ? error.message : 'The International calendar is temporarily unavailable.'
  });
}

function monthRequest(req) {
  if (!/^\d{4}$/.test(req.query.year || '') || !/^(?:[1-9]|1[0-2])$/.test(req.query.month || '')) {
    throw new InternationalCalendarError('Choose a valid month and year.', 400);
  }
  return [Number(req.query.year), Number(req.query.month)];
}

async function sendCalendar(req, res, service = getCalendar()) {
  try { return res.json(await service.events(...monthRequest(req))); }
  catch (error) { return fail(res, error); }
}

function registerCalendarStaffRoutes(router, { env, middleware, service = getCalendar }) {
  let programme;
  const getProgramme = () => {
    if (!programme) programme = createInternationalProgrammeCalendar({ env, calendar: service() });
    return programme;
  };
  const checkEnabled = (req, res, next) => enabled(env) ? next() : res.status(503).json({ error: 'International Google Calendar is not enabled.' });
  const checkProgramme = (req, res, next) => env.INTERNATIONAL_PROGRAMME_CALENDAR_ENABLED === 'true'
    ? next() : res.status(503).json({ error: 'The programme review feed is not enabled.' });
  const manage = (req, res, next) => {
    const user = res.locals.internationalSchoolUser;
    if (!user?.roles?.includes('ADMIN') && !user?.module_roles?.includes('lead-teacher')) {
      return res.status(403).json({ error: 'Only International Lead Teachers and administrators can configure the calendar.' });
    }
    return next();
  };
  const json = (req, res, next) => {
    if (!req.is('application/json') || (req.get('Sec-Fetch-Site') && req.get('Sec-Fetch-Site') !== 'same-origin')) {
      return res.status(403).json({ error: 'This action requires a same-origin request.' });
    }
    return next();
  };
  const wrap = handler => async (req, res) => {
    try { await handler(req, res); }
    catch (error) { fail(res, error); }
  };
  const save = req => new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
  router.get('/calendar/events', ...middleware, checkEnabled, (req, res) => sendCalendar(req, res, service()));
  router.get('/calendar/settings', ...middleware, checkEnabled, manage, wrap(async (req, res) => res.json(await service().status())));
  router.post('/calendar/connect', ...middleware, checkEnabled, manage, json, wrap(async (req, res) => {
    const url = service().connect(req.session, req.user.id);
    await save(req);
    res.json({ url });
  }));
  router.get('/calendar/callback', ...middleware, checkEnabled, manage, wrap(async (req, res) => {
    const pending = req.session.internationalCalendar;
    delete req.session.internationalCalendar;
    await save(req);
    await service().callback(pending, req.user.id, req.query.state, req.query.code);
    res.redirect('/international-school/content-view?kind=calendar');
  }));
  router.post('/calendar/settings', ...middleware, checkEnabled, manage, json, wrap(async (req, res) => {
    if (req.body?.confirmed !== true) throw new InternationalCalendarError('Confirm the calendars are appropriate for students and linked parents.', 400);
    await service().select(req.body.selected, req.body.writable);
    res.json({ saved: true });
  }));
  router.post('/calendar/events', ...middleware, checkEnabled, json, wrap(async (req, res) => {
    await service().createEvent(req.body);
    res.json({ created: true });
  }));
  router.get('/calendar/programme', ...middleware, checkEnabled, checkProgramme, wrap(async (req, res) => {
    res.json(await getProgramme().list());
  }));
  router.post('/calendar/programme', ...middleware, checkEnabled, checkProgramme, json, wrap(async (req, res) => {
    await getProgramme().publish(req.body, req.user.id);
    res.json({ created: true });
  }));
  router.post('/calendar/programme/remove', ...middleware, checkEnabled, checkProgramme, json, wrap(async (req, res) => {
    await getProgramme().remove(req.body?.id, req.user.id, req.body?.confirmed);
    res.json({ removed: true });
  }));
}

module.exports = { enabled, getCalendar, sendCalendar, registerCalendarStaffRoutes };
