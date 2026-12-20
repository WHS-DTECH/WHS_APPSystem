const test = require('node:test');
const assert = require('node:assert');
const PDFDocument = require('pdfkit');
const foodRoomRouter = require('../src/modules/foodRoom');
const calendarRouter = require('../src/legacy/food-room/routes/recipe_calendar_pdf');

function getRouteHandler(pathName) {
  const route = foodRoomRouter.stack.find((entry) => entry.route && entry.route.path === pathName);
  assert.ok(route, `Expected route for ${pathName} to exist`);
  return route.route.stack[0].handle;
}

test('Food Room public route redirects straight to the legacy homepage', async () => {
  let redirectedTo = null;
  const res = {
    redirect(url) {
      redirectedTo = url;
    }
  };

  await getRouteHandler('/')({}, res);

  assert.strictEqual(redirectedTo, '/food-room/index.html');
});

test('Food Room calendar parser reads an uploaded PDF with the installed PDF.js', async () => {
  const document = new PDFDocument({ compress: false, pdfVersion: '1.4' });
  const chunks = [];
  document.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    document.on('end', resolve);
    document.on('error', reject);
  });
  for (let i = 0; i < 50; i++) document.text('Week 1 Pasta recipe page');
  document.end();
  await finished;

  const handler = calendarRouter.stack.find(entry => entry.route?.path === '/parse').route.stack[0].handle;
  let status = 200;
  let body;
  const res = {
    status(code) { status = code; return this; },
    json(value) { body = value; return this; }
  };
  await handler({ body: { fileDataUrl: `data:application/pdf;base64,${Buffer.concat(chunks).toString('base64')}` } }, res);

  assert.strictEqual(status, 200, body?.error);
  assert.match(body.rawText, /Week 1/);
});
