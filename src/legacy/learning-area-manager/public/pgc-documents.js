(() => {
  const host = document.getElementById('la-documents');
  if (!host) return;
  const connect = document.getElementById('la-connect-documents');
  const choose = document.getElementById('la-import-document');
  const linkInput = document.getElementById('la-document-link');
  const importLink = document.getElementById('la-import-link');
  const status = document.getElementById('la-document-status');
  const list = document.getElementById('la-document-list');
  const heading = document.getElementById('la-document-heading');
  const tabLinks = document.querySelectorAll('[data-document-tab]');
  const uploadStatus = {
    pgc: document.getElementById('la-pgc-upload-status'),
    observation: document.getElementById('la-observation-upload-status')
  };
  const api = host.dataset.api;
  let kind = host.dataset.kind;
  let config, client, token = '', expires = 0, pending, expiryTimer, pickerReady = false, pickerError = '';
  let refreshSequence = 0;

  function resetUploads(label = 'Not checked') {
    for (const indicator of Object.values(uploadStatus)) indicator.textContent = label;
  }

  function setConnected(connected) {
    choose.disabled = !connected || !pickerReady;
    linkInput.disabled = !connected;
    importLink.disabled = !connected;
  }

  function message(text, error = false) {
    status.textContent = text;
    status.setAttribute('role', error ? 'alert' : 'status');
  }
  function script(src) {
    return new Promise((resolve, reject) => {
      const element = document.createElement('script');
      const timer = setTimeout(() => {
        element.remove();
        reject(new Error('Google Drive could not load. Check your connection and retry.'));
      }, 20000);
      element.src = src;
      element.onload = () => { clearTimeout(timer); resolve(); };
      element.onerror = () => { clearTimeout(timer); element.remove(); reject(new Error('Google Drive could not load. Check your connection and retry.')); };
      document.head.append(element);
    });
  }
  async function prepare() {
    const response = await fetch(api + 'config', { credentials: 'same-origin' });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Google Drive setup is unavailable.');
    config = result;
    if (!globalThis.google?.accounts?.oauth2) await script('https://accounts.google.com/gsi/client');
    pickerReady = false;
    pickerError = '';
    if (config.pickerConfigured) {
      try {
        if (!globalThis.gapi) await script('https://apis.google.com/js/api.js');
        await new Promise((resolve, reject) => globalThis.gapi.load('picker', {
          callback: resolve, onerror: () => reject(new Error('Google Drive chooser could not load.')),
          timeout: 20000, ontimeout: () => reject(new Error('Google Drive chooser timed out.'))
        }));
        pickerReady = true;
      } catch (error) { pickerError = error.message + ' You can import using a document link.'; }
    } else {
      pickerError = 'Google Drive chooser is not configured. You can import using a document link.';
    }
    client = globalThis.google.accounts.oauth2.initTokenClient({
      client_id: config.clientId, scope: config.scope, include_granted_scopes: false,
      callback: result => {
        if (!pending) return;
        if (result.error || !result.access_token ||
            (globalThis.google.accounts.oauth2.hasGrantedAllScopes &&
             !globalThis.google.accounts.oauth2.hasGrantedAllScopes(result, 'https://www.googleapis.com/auth/drive.readonly'))) {
          pending.reject(new Error('Google Drive permission was denied. No documents were changed.'));
        } else {
          token = result.access_token;
          expires = Date.now() + Number(result.expires_in || 300) * 1000;
          clearTimeout(expiryTimer);
          expiryTimer = setTimeout(() => {
            token = '';
            connect.textContent = 'Connect Google Drive';
            setConnected(false);
            resetUploads();
            list.replaceChildren();
            message('Google Drive access expired. Connect your school account again.', true);
          }, Math.max(0, expires - Date.now()));
          pending.resolve();
        }
        pending = undefined;
      },
      error_callback: () => { pending?.reject(new Error('Google sign-in was closed or blocked.')); pending = undefined; }
    });
    connect.disabled = false;
    connect.textContent = 'Connect Google Drive';
    message(pickerError || 'Connect your school Google account to view imported documents.', Boolean(pickerError));
  }
  function authorize() {
    return new Promise((resolve, reject) => {
      pending = { resolve, reject };
      try { client.requestAccessToken({ prompt: 'select_account' }); }
      catch { pending = undefined; reject(new Error('Google sign-in could not start.')); }
    });
  }
  async function request(path, body, binary = false) {
    if (!token || expires <= Date.now()) {
      token = '';
      connect.textContent = 'Connect Google Drive';
      setConnected(false);
      resetUploads();
      list.replaceChildren();
      throw new Error('Google Drive access expired. Connect your school account again.');
    }
    const response = await fetch(api + path, {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'x-pgc-csrf': config.csrf, 'x-pgc-drive-token': token },
      body: JSON.stringify(body)
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || 'The document operation failed.');
    }
    return binary ? response.blob() : response.json();
  }
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function renderBlocks(parent, blocks) {
    for (const block of blocks) {
      if (block.kind === 'text') {
        const paragraph = element('p', block.text);
        for (const link of block.links) {
          const anchor = element('a', link.label || 'Open linked resource');
          anchor.href = link.url;
          anchor.target = '_blank';
          anchor.rel = 'noopener noreferrer';
          paragraph.append(' ', anchor);
        }
        parent.append(paragraph);
      } else if (block.kind === 'table') {
        const scroll = element('div'); scroll.className = 'la-document-table-scroll';
        const table = element('table'); table.className = 'la-document-table';
        const tbody = element('tbody');
        for (const row of block.rows) {
          const tr = element('tr');
          for (const cell of row) {
            const td = element('td');
            renderBlocks(td, cell);
            tr.append(td);
          }
          tbody.append(tr);
        }
        table.append(tbody); scroll.append(table); parent.append(scroll);
      }
    }
  }
  function render(documents) {
    list.replaceChildren();
    if (!documents.length) {
      list.append(element('p', 'No imported documents are available to this Google account.'));
      return;
    }
    for (const record of documents) {
      const details = element('details');
      details.className = 'la-document-record';
      details.append(element('summary', record.title));
      const content = element('div');
      details.append(content);
      let sequence = 0;
      details.addEventListener('toggle', async () => {
        const requestNumber = ++sequence;
        content.replaceChildren();
        if (!details.open) return;
        try {
          const result = await request(encodeURIComponent(record.id) + '/view', {});
          if (!details.open || requestNumber !== sequence) return;
          content.append(element('p', result.sourceChanged
            ? 'The Drive document has changed since this import. Choose it again to refresh this saved copy.'
            : 'Imported ' + new Date(record.importedAt).toLocaleString('en-NZ') + '.'));
          content.append(element('p', result.form.warning));
          const exportButton = element('button', 'Export Word document');
          exportButton.type = 'button';
          exportButton.addEventListener('click', async () => {
            exportButton.disabled = true;
            try {
              const blob = await request(encodeURIComponent(record.id) + '/export', {}, true);
              const url = URL.createObjectURL(blob);
              const link = element('a');
              link.href = url; link.download = 'pgc-document.docx'; link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              message('Word document exported. The Drive original was not changed.');
            } catch (error) { message(error.message, true); }
            finally { exportButton.disabled = false; }
          });
          content.append(exportButton);
          renderBlocks(content, result.form.blocks);
        } catch (error) {
          if (requestNumber !== sequence) return;
          details.open = false;
          message(error.message, true);
        }
      });
      list.append(details);
    }
  }
  async function refresh() {
    const sequence = ++refreshSequence;
    let results;
    try {
      results = await Promise.all(['pgc', 'observation'].map(type => request('list', { kind: type })));
      if (!token || expires <= Date.now()) throw new Error('Google Drive access expired. Connect your school account again.');
    } catch (error) {
      if (sequence !== refreshSequence) return;
      resetUploads('Unable to check');
      list.replaceChildren();
      throw error;
    }
    if (sequence !== refreshSequence) return;
    for (const [index, type] of ['pgc', 'observation'].entries()) {
      uploadStatus[type].textContent = results[index].documents.length ? 'Uploaded' : 'None accessible';
    }
    render(results[kind === 'pgc' ? 0 : 1].documents);
    message('Imported documents are shown only while your Google account can access their Drive originals.');
  }
  async function selectTab(selected) {
    kind = selected === 'observation' ? 'observation' : 'pgc';
    host.dataset.kind = kind;
    heading.textContent = kind === 'pgc' ? 'PGC form' : 'Lesson observation';
    for (const link of tabLinks) {
      if (link.hasAttribute('data-document-jump')) continue;
      const active = link.dataset.documentTab === kind;
      link.classList.toggle('is-active', active);
      if (active) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    list.replaceChildren();
    if (token && expires > Date.now()) {
      try { await refresh(); } catch (error) { message(error.message, true); }
    } else {
      ++refreshSequence;
    }
  }
  for (const link of tabLinks) {
    link.addEventListener('click', event => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      history.pushState(null, '', link.href);
      selectTab(link.dataset.documentTab);
      if (link.hasAttribute('data-document-jump')) document.getElementById('pgc-documents-heading').scrollIntoView();
    });
  }
  globalThis.addEventListener('popstate', () => selectTab(new URL(location.href).searchParams.get('document')));
  function picker() {
    return new Promise((resolve, reject) => {
      let picker;
      try {
        const gp = globalThis.google.picker;
        const view = new gp.DocsView(gp.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(false)
          .setMimeTypes('application/vnd.google-apps.document,application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        picker = new gp.PickerBuilder().setTitle('Choose a PGC form or lesson observation')
          .setDeveloperKey(config.apiKey).setAppId(config.appId).setOAuthToken(token).setOrigin(location.origin)
          .addView(view).setCallback(result => {
            if (result.action === gp.Action.CANCEL) { picker.dispose(); resolve(null); }
            if (result.action === gp.Action.PICKED) {
              picker.dispose();
              if (!result.docs?.[0]?.id) reject(new Error('Google did not return a document. Try again.'));
              else resolve(result.docs[0]);
            }
          }).build();
        picker.setVisible(true);
      } catch { picker?.dispose(); reject(new Error('The Google Drive chooser could not open.')); }
    });
  }
  connect.disabled = true;
  connect.addEventListener('click', async () => {
    connect.disabled = true;
    try {
      if (!client) {
        await prepare();
        return;
      }
      await authorize();
      await refresh();
      setConnected(true);
      connect.textContent = 'Reconnect Google Drive';
      if (pickerError) message(pickerError, true);
    } catch (error) {
      token = ''; clearTimeout(expiryTimer); setConnected(false); resetUploads(); list.replaceChildren();
      connect.textContent = 'Connect Google Drive';
      if (!client) connect.textContent = 'Retry Google Drive setup';
      message(error.message, true);
    }
    finally { connect.disabled = false; }
  });
  choose.addEventListener('click', async () => {
    choose.disabled = true;
    const selectedKind = kind;
    try {
      if (!token || expires <= Date.now()) throw new Error('Google Drive access expired. Connect your school account again.');
      const file = await picker();
      if (!file) return;
      await importDocument({ fileId: file.id }, selectedKind);
    } catch (error) { message(error.message, true); }
    finally { setConnected(Boolean(token && expires > Date.now())); }
  });
  async function importDocument(source, selectedKind) {
    if (!confirm('Import this document for this staff profile? If it was imported before, its saved copy will be refreshed. The Drive original will not be changed.')) return;
    message('Importing and checking the document...');
    await request('import', { kind: selectedKind, ...source });
    try { await refresh(); }
    catch (error) { throw new Error('Document imported, but its status could not be refreshed: ' + error.message); }
    message('Document imported. Its Drive original was not changed.');
  }
  importLink.addEventListener('click', async () => {
    setConnected(false);
    try {
      if (!linkInput.value.trim()) throw new Error('Paste a Google Docs or Drive document link.');
      await importDocument({ fileUrl: linkInput.value.trim() }, kind);
    } catch (error) { message(error.message, true); }
    finally { setConnected(Boolean(token && expires > Date.now())); }
  });
  prepare().catch(error => { connect.disabled = false; connect.textContent = 'Retry Google Drive setup'; message(error.message, true); });
})();
