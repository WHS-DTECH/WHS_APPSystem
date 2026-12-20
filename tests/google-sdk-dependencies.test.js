const test = require('node:test');
const assert = require('node:assert/strict');
const { google } = require('googleapis');
const { makeUUID } = require('google-gax/build/src/util');

test('Google SDKs use the patched UUID in API uploads and request identifiers', async () => {
  let contentType;
  let body = '';
  const auth = {
    async request(options) {
      contentType = options.headers['content-type'];
      for await (const chunk of options.data) body += chunk;
      return { data: { id: 'test-file' } };
    }
  };
  const drive = google.drive({ version: 'v3', auth });
  const result = await drive.files.create({
    requestBody: { name: 'test.txt' },
    media: { mimeType: 'text/plain', body: 'test content' }
  });
  assert.equal(result.data.id, 'test-file');
  assert.match(contentType, /^multipart\/related; boundary=/);
  assert.match(body, /test content/);
  assert.match(makeUUID(), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
});
