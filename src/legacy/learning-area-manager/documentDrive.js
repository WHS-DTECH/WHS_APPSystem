const { DOCX, GOOGLE_DOC, MAX_FILE } = require('./documents');
const SCOPE = 'openid email https://www.googleapis.com/auth/drive.readonly';
const FILE_ID = /^[A-Za-z0-9_-]{10,200}$/;

function configuration(env) {
  const { GOOGLE_DRIVE_CLIENT_ID: clientId, GOOGLE_DRIVE_API_KEY: apiKey, GOOGLE_DRIVE_APP_ID: appId } = env;
  if (!clientId || !apiKey || !/^\d+$/.test(appId || '')) {
    throw new Error('Google Drive is not configured. Check the linked Google_Drive environment group.');
  }
  return { clientId, apiKey, appId, scope: SCOPE };
}

function createDocumentDrive(fetchImpl = fetch) {
  async function request(url, token) {
    let response;
    try {
      response = await fetchImpl(url, {
        headers: { Authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(30000), redirect: 'error'
      });
    } catch {
      throw new Error('Google Drive could not be reached. Retry without changing the saved forms.');
    }
    return response;
  }
  async function identity(token, user) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 4096 || /[\r\n]/.test(token)) {
      throw new Error('Connect your school Google account to view these documents.');
    }
    const response = await request('https://www.googleapis.com/oauth2/v3/userinfo', token);
    if (!response.ok) throw new Error('Google sign-in expired or was denied. Connect your school account again.');
    const profile = await response.json();
    if (profile.email_verified !== true || typeof profile.email !== 'string' ||
        typeof user.email !== 'string' || profile.email.toLowerCase() !== user.email.toLowerCase()) {
      throw new Error('Choose the same school Google account used to sign in to LA Manager.');
    }
  }
  async function metadata(token, id) {
    if (!FILE_ID.test(id)) throw new Error('Choose a valid Google Drive document.');
    const response = await request('https://www.googleapis.com/drive/v3/files/' + id +
      '?supportsAllDrives=true&fields=id,name,mimeType,version,trashed,capabilities(canDownload)', token);
    if (response.status === 404) return null;
    if (!response.ok) throw new Error('Google Drive could not verify access to a document (HTTP ' + response.status + ').');
    const file = await response.json();
    if (file.id !== id || file.trashed || !file.capabilities?.canDownload ||
        ![DOCX, GOOGLE_DOC].includes(file.mimeType) || typeof file.name !== 'string' ||
        typeof file.version !== 'string') return null;
    return file;
  }
  async function download(token, file) {
    const suffix = file.mimeType === GOOGLE_DOC ? '/export?mimeType=' + encodeURIComponent(DOCX) :
      '?alt=media&supportsAllDrives=true';
    const response = await request('https://www.googleapis.com/drive/v3/files/' + file.id + suffix, token);
    if (!response.ok) throw new Error('Google Drive could not export the document (HTTP ' + response.status + ').');
    const advertised = Number(response.headers.get('content-length'));
    if (advertised > MAX_FILE) throw new Error('The exported document exceeds the 8 MB import limit.');
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Google Drive returned an empty document.');
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_FILE) {
        await reader.cancel();
        throw new Error('The exported document exceeds the 8 MB import limit.');
      }
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  }
  return { identity, metadata, download };
}

module.exports = { configuration, createDocumentDrive, FILE_ID };
