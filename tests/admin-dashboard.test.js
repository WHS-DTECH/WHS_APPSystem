const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const ejs = require('ejs');
const { parseDocument, DomUtils } = require('htmlparser2');

test('admin dashboard groups every existing tool and orders the app lifecycle without implying automatic release', async () => {
  const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'admin', 'index.ejs'), {
    title: 'Administrator Dashboard', activeRole: 'ADMIN', users: 58, roles: 5, modules: 16
  });
  const document = parseDocument(html);
  const byId = id => DomUtils.findOne(node => node.attribs?.id === id, document.children, true);
  const links = node => DomUtils.findAll(item => item.name === 'a', node.children).map(item => item.attribs.href);
  const lifecycle = byId('app-lifecycle');
  const steps = DomUtils.findOne(node => node.name === 'ol', lifecycle.children, true);
  const items = steps.children.filter(node => node.name === 'li');
  assert.equal(items.length, 5);
  assert.deepEqual(items.map(links), [
    ['/admin/student-builders'], ['/student-apps/transitions'],
    ['/module-builder', '/module-builder/new', '/admin/hosted-app-release'], ['/module-builder/production'], ['/admin/project-transition']
  ]);
  assert.match(DomUtils.textContent(items[3]), /eligible Module Builder projects only/);
  assert.match(DomUtils.textContent(items[3]), /development web service is suspended; databases stay separate/);
  assert.match(DomUtils.textContent(items[4]), /optional/);
  assert.match(DomUtils.textContent(byId('hosted-apps-heading').parent), /Guidance Counsellor App are not listed/);
  assert.deepEqual(links(byId('people-access')), [
    '/admin/users', '/admin/teachers', '/admin/roles', '/admin/firebase-users', '/admin/google-login'
  ]);
  assert.deepEqual(links(byId('school-data')), [
    '/admin/kamar-uploader', '/learning-sites/admin', '/admin/hub-access',
    '/admin/technology-hub', '/sewing-hub/admin'
  ]);
  assert.deepEqual(links(byId('system-support')), [
    '/admin/system-manager', '/admin/infrastructure-costs', '/admin/security-notices', '/admin/school-terms',
    '/admin/maintenance-notifications', '/admin/helpdesk'
  ]);
  const tools = links(document).filter(href => !href.startsWith('#'));
  assert.equal(tools.length, 25);
  assert.equal(new Set(tools).size, 25);
  assert.ok(tools.includes('/admin/modules'));
  assert.ok(tools.includes('/admin/launchpad'));
  for (const id of ['app-lifecycle', 'people-access', 'school-data', 'system-support']) {
    assert.ok(links(document).includes(`#${id}`));
    assert.ok(byId(id));
  }
});
