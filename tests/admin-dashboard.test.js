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
  assert.equal(items.length, 3);
  assert.deepEqual(items.map(links), [
    ['/module-builder/new', '/admin/student-builders'], ['/module-builder'],
    ['/admin/hosted-app-release', '/module-builder/production', '/admin/project-transition']
  ]);
  assert.deepEqual(items.map(item => DomUtils.textContent(DomUtils.findOne(node => node.name === 'h3', item.children)).trim()),
    ['1 Make', '2 Process', '3 Release & Transition']);
  assert.match(DomUtils.textContent(items[2]), /development web service is suspended; databases stay separate/);
  assert.match(DomUtils.textContent(items[2]), /optional/);
  assert.equal(byId('hosted-apps-heading'), null);
  assert.ok(!links(lifecycle).includes('/admin/modules'));
  assert.ok(!links(lifecycle).includes('/admin/launchpad'));
  assert.deepEqual(links(byId('people-access')), [
    '/admin/users', '/admin/roles', '/admin/firebase-users', '/admin/google-login'
  ]);
  assert.deepEqual(links(byId('school-data')), [
    '/admin/kamar-uploader', '/admin/student-data-cleanup', '/admin/guidance-recovery', '/learning-sites/admin', '/admin/hub-access',
    '/admin/technology-hub', '/sewing-hub/admin'
  ]);
  assert.deepEqual(links(byId('system-support')), [
    '/dtech-hub/', '/admin/system-manager', '/admin/infrastructure-costs', '/admin/security-recovery', '/admin/security-notices', '/admin/school-terms',
    '/admin/maintenance-notifications', '/admin/helpdesk', '/admin/modules', '/admin/launchpad'
  ]);
  const tools = links(document).filter(href => !href.startsWith('#'));
  assert.equal(tools.length, 27);
  assert.equal(new Set(tools).size, 27);
  assert.match(DomUtils.textContent(byId('system-support')), /ClassSystem/);
  assert.ok(!tools.includes('/admin/teachers'));
  assert.ok(tools.includes('/admin/modules'));
  assert.ok(tools.includes('/admin/launchpad'));
  for (const id of ['app-lifecycle', 'people-access', 'school-data', 'system-support']) {
    assert.ok(links(document).includes(`#${id}`));
    assert.ok(byId(id));
  }
});
