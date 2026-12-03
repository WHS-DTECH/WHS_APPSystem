const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const express = require('express');
const JSZip = require('jszip');
const { importDocument, DOCX } = require('./documents');
const { configuration, createDocumentDrive, fileIdFromLink } = require('./documentDrive');
const { createModuleRouter } = require('./app');

async function sample(heading = 'Professional Growth Cycle') {
  const zip = new JSZip();
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document
    xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>
    <w:p><w:r><w:t>${heading}</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Teacher</w:t></w:r></w:p></w:tc>
    <w:tc><w:p><w:hyperlink r:id="r1"><w:r><w:t>Evidence</w:t></w:r></w:hyperlink></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Nested note</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
    </w:tc></w:tr></w:tbl></w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', `<?xml version="1.0"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"
      Target="https://example.test/evidence" TargetMode="External"/></Relationships>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

test('imports supported forms with nested tables and links, rejecting mismatched or invalid documents', async () => {
  const file = await sample();
  const form = await importDocument(file, 'pgc');
  const cell = form.blocks[1].rows[0][1];
  assert.equal(cell[0].links[0].url, 'https://example.test/evidence');
  assert.equal(cell[1].rows[0][0][0].text, 'Nested note');
  await assert.rejects(importDocument(file, 'observation'), /chosen PGC form or lesson observation/);
  assert.ok((await importDocument(await sample('Lesson observation'), 'observation')).blocks.length);
  await assert.rejects(importDocument(Buffer.from('not a word file'), 'pgc'), /valid Word/);
  const zip = new JSZip();
  zip.file('word/document.xml', '<!DOCTYPE x [<!ENTITY x "x">]><x/>');
  await assert.rejects(importDocument(await zip.generateAsync({ type: 'nodebuffer' }), 'pgc'), /not supported/);
});

test('Drive identity must match the signed-in school account and files require current download access', async () => {
  let email = 'teacher@example.test', allowed = true;
  const drive = createDocumentDrive(async url => {
    if (url.includes('/userinfo')) return Response.json({ email, email_verified: true });
    if (!allowed) return new Response('', { status: 404 });
    return Response.json({ id: 'fixture_drive_id', name: 'Example', mimeType: DOCX, version: '1',
      capabilities: { canDownload: true } });
  });
  await drive.identity('valid-token-xxxxxxxxxxxx', { email });
  email = 'other@example.test';
  await assert.rejects(drive.identity('valid-token-xxxxxxxxxxxx', { email: 'teacher@example.test' }), /same school Google account/);
  assert.ok(await drive.metadata('valid-token-xxxxxxxxxxxx', 'fixture_drive_id'));
  allowed = false;
  assert.equal(await drive.metadata('valid-token-xxxxxxxxxxxx', 'fixture_drive_id'), null);
});

test('document links accept only supported Google file URLs and valid IDs', () => {
  for (const link of [
    'https://docs.google.com/document/d/fixture_drive_id/edit?usp=sharing',
    'https://docs.google.com/document/u/0/d/fixture_drive_id/edit',
    'https://drive.google.com/file/d/fixture_drive_id/view',
    'https://drive.google.com/open?id=fixture_drive_id'
  ]) assert.equal(fileIdFromLink(link), 'fixture_drive_id');
  for (const link of [
    'http://docs.google.com/document/d/fixture_drive_id/edit',
    'https://docs.google.com.evil.test/document/d/fixture_drive_id/edit',
    'https://someone@docs.google.com/document/d/fixture_drive_id/edit',
    'https://docs.google.com:444/document/d/fixture_drive_id/edit',
    'https://drive.google.com/drive/folders/fixture_drive_id',
    'https://drive.google.com/open?id=fixture_drive_id&id=other_drive_id',
    'https://docs.google.com/document/d/short/edit',
    'not a URL'
  ]) assert.equal(fileIdFromLink(link), null, link);
});

test('Drive sign-in can be configured without the optional Picker', () => {
  assert.equal(configuration({ GOOGLE_DRIVE_CLIENT_ID: 'client' }).pickerConfigured, false);
  assert.equal(configuration({ GOOGLE_DRIVE_CLIENT_ID: 'client', GOOGLE_DRIVE_API_KEY: 'key',
    GOOGLE_DRIVE_APP_ID: '123' }).pickerConfigured, true);
  assert.throws(() => configuration({}), /sign-in is not configured/);
});

test('profile upload indicators reflect accessible documents for both tabs and clear on expiry or failure', async () => {
  const nodes = {};
  function node() {
    return {
      textContent: '', disabled: false, value: '', dataset: {}, listeners: {},
      addEventListener(event, callback) { this.listeners[event] = callback; },
      setAttribute() {}, removeAttribute() {}, hasAttribute(name) { return name === 'data-document-jump' && this.jump; },
      classList: { toggle() {} }, append() {}, replaceChildren() {}, scrollIntoView() {}
    };
  }
  for (const id of ['la-documents', 'la-connect-documents', 'la-import-document', 'la-document-link',
    'la-import-link', 'la-document-status', 'la-document-list', 'la-pgc-upload-status', 'la-observation-upload-status',
    'la-document-heading', 'pgc-documents-heading']) {
    nodes[id] = node();
  }
  nodes['la-documents'].dataset = { api: '/documents/', kind: 'observation' };
  const links = ['pgc', 'observation'].map(kind => {
    const link = node();
    link.dataset.documentTab = kind;
    link.href = `https://app.test/profile?document=${kind}`;
    return link;
  });
  let observationUploaded = false, failObservation = false, expiry, signIns = 0, popstate;
  const lists = [];
  const location = { href: links[1].href };
  const context = {
    document: { getElementById: id => nodes[id], createElement: node, querySelectorAll: () => links },
    location, URL,
    history: { pushState: (_state, _title, url) => { location.href = url; } },
    addEventListener: (event, callback) => { if (event === 'popstate') popstate = callback; },
    fetch: async (url, options) => {
      if (url.endsWith('config')) return { ok: true, json: async () => ({ clientId: 'client', scope: 'scope', csrf: 'csrf' }) };
      if (url.endsWith('import')) { observationUploaded = true; return { ok: true, json: async () => ({}) }; }
      const { kind } = JSON.parse(options.body);
      lists.push(kind);
      if (kind === 'observation' && failObservation) return { ok: false, json: async () => ({ error: 'Drive unavailable' }) };
      return { ok: true, json: async () => ({ documents: kind === 'pgc' || observationUploaded ? [{ id: '1', title: 'Example' }] : [] }) };
    },
    google: { accounts: { oauth2: { initTokenClient: options => ({
      requestAccessToken: () => { signIns++; options.callback({ access_token: 'token', expires_in: 300 }); }
    }) } } },
    setTimeout: callback => { expiry = callback; return 1; }, clearTimeout() {}, confirm: () => true
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('./public/pgc-documents.js'), 'utf8'), context);
  await new Promise(resolve => setImmediate(resolve));
  await nodes['la-connect-documents'].listeners.click();
  assert.deepEqual(lists, ['pgc', 'observation']);
  assert.equal(nodes['la-pgc-upload-status'].textContent, 'Uploaded');
  assert.equal(nodes['la-observation-upload-status'].textContent, 'None accessible');
  links[0].listeners.click({ button: 0, preventDefault() {} });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nodes['la-document-heading'].textContent, 'PGC form');
  assert.equal(signIns, 1, 'switching document tabs reuses the same connection');
  assert.deepEqual(lists, ['pgc', 'observation', 'pgc', 'observation']);
  location.href = links[1].href;
  await popstate();
  assert.equal(nodes['la-document-heading'].textContent, 'Lesson observation');
  assert.equal(signIns, 1, 'browser history also retains the connection');
  nodes['la-document-link'].value = 'https://docs.google.com/document/d/fixture_drive_id/edit';
  await nodes['la-import-link'].listeners.click();
  assert.equal(nodes['la-observation-upload-status'].textContent, 'Uploaded');
  expiry();
  assert.equal(nodes['la-pgc-upload-status'].textContent, 'Not checked');
  assert.equal(nodes['la-observation-upload-status'].textContent, 'Not checked');
  failObservation = true;
  await nodes['la-connect-documents'].listeners.click();
  assert.equal(nodes['la-pgc-upload-status'].textContent, 'Not checked');
  assert.equal(nodes['la-observation-upload-status'].textContent, 'Not checked');
  assert.match(nodes['la-document-status'].textContent, /Drive unavailable/);
});

test('profile documents preserve multiple imports and recheck profile, account and Drive access', async t => {
  const file = await sample();
  let canViewProfile = true, canViewDrive = true, version = '1';
  const stored = new Map();
  const query = async (sql, args) => {
    if (/CREATE TABLE/.test(sql)) return { rows: [] };
    if (/INSERT INTO/.test(sql)) {
      const [id, staff, kind, driveId, driveVersion, title, form, docx] = args;
      const existing = [...stored.values()].find(record => record.staff === staff && record.kind === kind && record.drive_id === driveId);
      const record = { id: existing?.id || id, staff, kind, drive_id: driveId, drive_version: driveVersion,
        title, form: JSON.parse(form), docx, imported_at: new Date().toISOString() };
      stored.set(record.id, record);
      return { rows: [{ id: record.id }] };
    }
    if (/WHERE staff_id/.test(sql)) return { rows: [...stored.values()].filter(row => row.staff === args[0] && row.kind === args[1]) };
    if (/WHERE id=/.test(sql)) return { rows: [...stored.values()].filter(row => row.id === args[0] && row.staff === args[1]) };
    throw new Error('Unexpected query');
  };
  const drive = {
    identity: async token => { if (token !== 'valid') throw new Error('Wrong school account.'); },
    metadata: async (_token, id) => canViewDrive ? { id, name: 'Synthetic document', mimeType: DOCX, version } : null,
    download: async () => file
  };
  const session = {};
  const app = express();
  app.use((req, _res, next) => {
    req.session = session;
    req.user = { email: 'teacher@example.test', roles: ['Teacher'] };
    next();
  });
  app.use('/module', createModuleRouter({
    documentQuery: query, documentDrive: drive,
    documentEnv: { GOOGLE_DRIVE_CLIENT_ID: 'client', GOOGLE_DRIVE_API_KEY: 'key', GOOGLE_DRIVE_APP_ID: '123' },
    loadTeam: async () => ({ access: { all: false, departments: [] }, departments: [], myId: '1', unmatched: false,
      people: canViewProfile ? [{ id: '1', name: 'Example Teacher', code: 'ET', departments: [], own: true }] : [] })
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module/staff-development/profile/1/documents/`;
  const profile = await (await fetch(base.replace('/documents/', ''))).text();
  assert.match(profile, /id="la-pgc-upload-status" role="status">Not checked/);
  assert.match(profile, /id="la-observation-upload-status" role="status">Not checked/);
  assert.equal((profile.match(/id="la-connect-documents"/g) || []).length, 1);
  assert.match(profile, /data-document-tab="pgc" data-document-jump>PGC form/);
  assert.match(profile, /data-document-tab="observation" data-document-jump>Lesson observation/);
  const config = await (await fetch(base + 'config')).json();
  const post = (url, body, token = 'valid', csrf = config.csrf) => fetch(base + url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-pgc-csrf': csrf, 'x-pgc-drive-token': token },
    body: JSON.stringify(body)
  });
  const selection = { kind: 'pgc', fileId: 'fixture_drive_id' };
  assert.equal((await post('import', selection, 'valid', 'wrong')).status, 403);
  assert.equal((await post('import', selection, 'wrong')).status, 400);
  const first = await (await post('import', selection)).json();
  const linkSelection = { kind: 'pgc', fileUrl: 'https://docs.google.com/document/d/other_drive_id_123/edit' };
  assert.equal((await post('import', linkSelection, 'wrong')).status, 400);
  assert.equal((await post('import', { ...linkSelection, fileUrl: 'https://evil.test/file/d/other_drive_id_123' })).status, 400);
  assert.equal((await post('import', linkSelection)).status, 200);
  assert.equal((await post('import', { ...selection, kind: 'observation' })).status, 400);
  assert.equal(stored.size, 2, 'a mismatched document leaves saved records untouched');
  let result = await (await post('list', { kind: 'pgc' })).json();
  assert.equal(result.documents.length, 2);
  assert.equal(result.documents[0].form, undefined);
  assert.ok((await (await post(first.id + '/view', {})).json()).form.blocks.length);
  assert.deepEqual(Buffer.from(await (await post(first.id + '/export', {})).arrayBuffer()), file);
  version = '2';
  result = await (await post('list', { kind: 'pgc' })).json();
  assert.ok(result.documents.every(record => record.sourceChanged));
  assert.equal((await post('import', selection)).status, 200);
  assert.equal(stored.size, 2, 'refreshing one document preserves the other');
  canViewDrive = false;
  assert.equal((await post('import', linkSelection)).status, 404);
  assert.deepEqual((await (await post('list', { kind: 'pgc' })).json()).documents, []);
  assert.equal((await post(first.id + '/view', {})).status, 404);
  assert.equal((await post(first.id + '/export', {})).status, 404);
  canViewProfile = false;
  assert.equal((await post('list', { kind: 'pgc' })).status, 404);
});

test('document storage works in an isolated PostgreSQL database', { skip: !process.env.PGC_TEST_DATABASE_URL }, async t => {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.PGC_TEST_DATABASE_URL });
  t.after(() => pool.end());
  const doc = await sample();
  const drive = {
    identity: async () => {},
    metadata: async (_token, id) => ({ id, name: 'Synthetic document', mimeType: DOCX, version: '1' }),
    download: async () => doc
  };
  const session = {};
  const app = express();
  app.use((req, _res, next) => { req.session = session; req.user = { roles: ['Teacher'] }; next(); });
  app.use('/module', createModuleRouter({
    documentQuery: (...args) => pool.query(...args), documentDrive: drive,
    documentEnv: { GOOGLE_DRIVE_CLIENT_ID: 'client', GOOGLE_DRIVE_API_KEY: 'key', GOOGLE_DRIVE_APP_ID: '123' },
    loadTeam: async () => ({ access: { all: false, departments: [] }, departments: [], myId: '1', unmatched: false,
      people: [{ id: '1', name: 'Example Teacher', code: 'ET', departments: [], own: true }] })
  }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}/module/staff-development/profile/1/documents/`;
  const config = await (await fetch(base + 'config')).json();
  const post = (url, body) => fetch(base + url, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-pgc-csrf': config.csrf, 'x-pgc-drive-token': 'test' },
    body: JSON.stringify(body) });
  const imported = await post('import', { kind: 'pgc', fileId: 'fixture_drive_id' });
  assert.equal(imported.status, 200);
  const id = (await imported.json()).id;
  assert.equal((await (await post('list', { kind: 'pgc' })).json()).documents.length, 1);
  assert.ok((await (await post(id + '/view', {})).json()).form.blocks.length);
  assert.deepEqual(Buffer.from(await (await post(id + '/export', {})).arrayBuffer()), doc);
});
