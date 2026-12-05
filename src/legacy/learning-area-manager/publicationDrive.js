const { FILE_ID, createDocumentDrive } = require('./documentDrive');
const { GOOGLE_DOC, DOCX } = require('./documents');
const { fingerprint, embeddedImages, compareImages, MAX_FILE, IMAGE_MIME_TYPES } = require('./publicationImages');
const { readTop10 } = require('./techEventSummary');

const ARCHIVE = '1fqQj8I4KK97eVbby6TgEHag6rMu43frl';
const WORKING_2026 = '1p3r34FyglWqbfAXMZlY27Emoe7kBzmVH';
const POUNAMU_2026 = '1sROVM6A9B62wor8xv6amEPYV-mJcD6bh';
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const FIELDS = 'id,name,mimeType,parents,version,modifiedTime,trashed,size,shortcutDetails(targetId,targetMimeType),capabilities(canAddChildren,canEdit,canDownload)';
const folderUrl = id => 'https://drive.google.com/drive/folders/' + id;
const fileUrl = id => 'https://drive.google.com/file/d/' + id + '/view';

function createPublicationDrive({ fetchImpl = fetch } = {}) {
  const documents = createDocumentDrive(fetchImpl);
  async function request(token, path, options = {}, json = true) {
    const response = await fetchImpl('https://www.googleapis.com/drive/v3/' + path, {
      ...options, headers: { Authorization: 'Bearer ' + token, ...options.headers },
      redirect: 'error', signal: AbortSignal.timeout(45000)
    });
    if (!response.ok) throw Object.assign(new Error('Publication Drive request failed (HTTP ' + response.status + '). Check your school account and folder permissions.'), { status: 502 });
    return json ? response.json() : response;
  }
  async function metadata(token, id) {
    if (!FILE_ID.test(id)) throw new Error('Invalid publication file or folder ID.');
    const file = await request(token, 'files/' + id + '?supportsAllDrives=true&fields=' + FIELDS);
    if (file.id !== id || file.trashed) throw new Error('The publication file is unavailable.');
    return file;
  }
  async function list(token, parent) {
    if (!FILE_ID.test(parent)) throw new Error('Invalid configured publication folder.');
    if ((await metadata(token, parent)).mimeType !== FOLDER) throw new Error('The configured publication folder is not an accessible folder.');
    const files = [], seen = new Set();
    let pageToken;
    do {
      const parameters = new URLSearchParams({ q: `'${parent}' in parents and trashed=false`,
        fields: `nextPageToken,files(${FIELDS})`, pageSize: '100', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
        ...(pageToken ? { pageToken } : {}) });
      const result = await request(token, 'files?' + parameters);
      if (!Array.isArray(result.files) || result.files.some(file => !FILE_ID.test(file.id) || !file.parents?.includes(parent) || file.trashed)) {
        throw new Error('The publication folder listing could not be verified.');
      }
      files.push(...result.files);
      pageToken = result.nextPageToken;
      if (pageToken && (typeof pageToken !== 'string' || seen.has(pageToken) || seen.size >= 50)) throw new Error('The publication folder listing is incomplete.');
      if (pageToken) seen.add(pageToken);
    } while (pageToken);
    return files;
  }
  async function resolve(token, file) {
    const seen = new Set();
    while (file.mimeType === SHORTCUT) {
      if (seen.has(file.id) || seen.size >= 5) throw new Error('The article shortcut could not be resolved.');
      seen.add(file.id);
      file = await metadata(token, file.shortcutDetails?.targetId);
    }
    return file;
  }
  async function editorFolder(token, id) {
    let current = await metadata(token, id);
    if (current.mimeType !== FOLDER) throw new Error('The Pounamu audit source must be a folder.');
    const seen = new Set();
    while (current) {
      if (current.id === ARCHIVE || current.id === WORKING_2026 || seen.has(current.id) || seen.size > 20) {
        throw new Error('The editor submission source must be outside the Technology working archive.');
      }
      seen.add(current.id);
      if (!current.parents?.length) break;
      if (current.parents.length !== 1) throw new Error('The editor folder ancestry is ambiguous.');
      current = await metadata(token, current.parents[0]);
    }
  }
  async function workingTreeFolder(token, id, requireAdd = true) {
    let current = await metadata(token, id);
    const seen = new Set();
    const target = current;
    while (current.id !== ARCHIVE) {
      if (current.mimeType !== FOLDER || current.id === POUNAMU_2026 || seen.has(current.id) ||
          seen.size >= 8 || current.parents?.length !== 1) throw Object.assign(new Error('Uploads are allowed only inside the Technology School Magazine Articles working archive. Pounamu is read-only.'), { status: 403 });
      seen.add(current.id);
      current = await metadata(token, current.parents[0]);
    }
    if (target.mimeType !== FOLDER || (requireAdd && !target.capabilities?.canAddChildren)) throw Object.assign(new Error('Your Google account cannot add files to this working folder.'), { status: 403 });
    return target;
  }
  async function folder(token, parent, name) {
    const destination = await workingTreeFolder(token, parent, false);
    const matches = (await list(token, parent)).filter(file => file.mimeType === FOLDER && file.name === name);
    if (matches.length > 1) throw new Error('Multiple matching working folders exist. Ask the HOLA to configure the correct folder.');
    if (matches.length) return matches[0].id;
    if (!destination.capabilities?.canAddChildren) throw new Error('Your Google account cannot create the missing working folder. Ask the HOLA to prepare it or check existing folder permissions.');
    return (await request(token, 'files?supportsAllDrives=true&fields=id', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] })
    })).id;
  }
  async function workingFolder(token, year, discipline, recordId) {
    const names = { overall: 'Technology', dtech: 'DTECH & COMP', hard: 'WOOD & FURN', text: 'TEXT', food: 'FOOD & HOSP', story: 'Stories for later' };
    if (![2026, 2027].includes(year) || !Object.hasOwn(names, discipline) || !/^[0-9a-f-]{36}$/.test(recordId)) throw new Error('Invalid contribution folder request.');
    const yearId = year === 2026 ? WORKING_2026 : await folder(token, ARCHIVE, String(year));
    if (discipline === 'overall') {
      await workingTreeFolder(token, yearId);
      return { id: yearId, yearId };
    }
    const disciplineId = await folder(token, yearId, names[discipline]);
    return { id: await folder(token, disciplineId, recordId), yearId, disciplineId };
  }
  async function upload(token, parent, name, mimeType, buffer, id, expectedVersion) {
    await workingTreeFolder(token, parent, !id);
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_FILE) throw new Error('Files must be under 8 MB.');
    if (id) {
      const previous = await metadata(token, id);
      if (!previous.parents?.includes(parent) || !previous.capabilities?.canEdit || previous.mimeType !== mimeType) throw new Error('The saved article is no longer editable in its working contribution folder.');
      if (expectedVersion && previous.version !== expectedVersion) {
        throw Object.assign(new Error('The article changed in Drive since the last portal save. Open the original and review those changes; the portal has not overwritten them. You can submit the updated original for HOLA review without saving over it.'), { status: 409 });
      }
    }
    const boundary = 'publication_' + require('node:crypto').randomBytes(16).toString('hex');
    const body = Buffer.concat([Buffer.from('--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify({ name, mimeType, ...(!id ? { parents: [parent] } : {}) }) +
      '\r\n--' + boundary + '\r\nContent-Type: ' + mimeType + '\r\n\r\n'), buffer, Buffer.from('\r\n--' + boundary + '--')]);
    const response = await fetchImpl('https://www.googleapis.com/upload/drive/v3/files' + (id ? '/' + id : '') +
      '?uploadType=multipart&supportsAllDrives=true&fields=id,name,mimeType,version,parents', {
      method: id ? 'PATCH' : 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary=' + boundary },
      body, redirect: 'error', signal: AbortSignal.timeout(60000)
    });
    if (!response.ok) throw Object.assign(new Error('The publication file could not be saved to the working folder (HTTP ' + response.status + '). Your contribution was not submitted.'), { status: 502 });
    const file = await response.json();
    if (!FILE_ID.test(file.id) || !file.parents?.includes(parent) || file.mimeType !== mimeType || typeof file.version !== 'string') {
      throw new Error('The uploaded file type, version or working-folder location could not be verified. Check the working folder before retrying.');
    }
    return file;
  }
  async function check(token, article, siblings, decisions, photosRequired) {
    const resolved = await resolve(token, article);
    if (![GOOGLE_DOC, DOCX].includes(resolved.mimeType)) throw new Error('Only Google Docs and Word articles can be checked.');
    const embedded = await embeddedImages(await documents.download(token, resolved));
    const separate = [];
    const photos = siblings.filter(file => IMAGE_MIME_TYPES.includes(file.mimeType));
    if (photos.length > 100) throw new Error('More than 100 separate images require a manual image check.');
    for (const file of photos) {
      const signature = await fingerprint(await documents.download(token, file));
      const after = await metadata(token, file.id);
      if (after.version !== file.version) throw new Error('An image changed while checking. Refresh the audit.');
      separate.push({ id: file.id, name: file.name, ...signature });
    }
    if ((await metadata(token, resolved.id)).version !== resolved.version) throw new Error('The article changed while checking. Refresh the audit.');
    return { ...compareImages(embedded, separate, decisions, photosRequired), articleId: resolved.id, articleTitle: resolved.name };
  }
  return { identity: documents.identity, list, metadata, resolve, editorFolder, workingFolder, upload, check,
    top10: (token, spreadsheetId) => readTop10(token, spreadsheetId, fetchImpl) };
}

module.exports = { createPublicationDrive, ARCHIVE, WORKING_2026, POUNAMU_2026, FOLDER, SHORTCUT, GOOGLE_DOC, DOCX, folderUrl, fileUrl };
