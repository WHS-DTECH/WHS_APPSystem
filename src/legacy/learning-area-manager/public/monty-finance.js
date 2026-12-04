(() => {
  const host = document.getElementById('la-monty-summary');
  if (!host) return;
  const connect = document.getElementById('la-monty-connect');
  const refresh = document.getElementById('la-monty-refresh');
  const status = document.getElementById('la-monty-status');
  const content = document.getElementById('la-monty-content');
  const heading = document.getElementById('budget-workspace-heading');
  const workspace = document.getElementById('la-budget-workspace');
  const sources = document.getElementById('la-budget-sources');
  const tabs = document.querySelectorAll('.la-budget-tabs a');
  const disciplines = { dtech: 'DTECH', text: 'TEXT', food: 'FOOD', wood: 'WOOD' };
  let client, token = '', expires = 0, expiryTimer, sequence = 0;

  function message(text, error = false) {
    status.textContent = text;
    status.setAttribute('role', error ? 'alert' : 'status');
  }
  function setTabPercentages(percentages) {
    if (!percentages || typeof percentages !== 'object' || Array.isArray(percentages)) {
      throw new Error('The MONTY tab percentages could not be verified.');
    }
    for (const tab of tabs) {
      const discipline = new URL(tab.href).searchParams.get('tab');
      if (!Object.hasOwn(disciplines, discipline)) continue;
      const percentage = percentages[discipline];
      if (percentage !== undefined && percentage !== '' &&
          (typeof percentage !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(percentage))) {
        throw new Error('The MONTY tab percentages could not be verified.');
      }
      tab.textContent = disciplines[discipline] +
        (percentage !== undefined && percentage !== '' ? ` ${percentage}%` : '');
    }
  }
  function clearConnection() {
    token = '';
    expires = 0;
    sequence++;
    clearTimeout(expiryTimer);
    refresh.disabled = true;
    content.replaceChildren();
    setTabPercentages({});
    connect.textContent = 'Connect Google Drive';
  }
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function render(result) {
    content.append(element('h4', result.heading));
    content.append(element('p', `${result.period}. Received ${result.source.receivedDate}; year folder ${result.source.year}.`));
    const scroll = element('div'); scroll.className = 'la-monty-scroll';
    const table = element('table'); table.className = 'la-monty-table';
    table.append(element('caption', `${disciplines[host.dataset.discipline]} MONTY summary`));
    const thead = element('thead'), headerRow = element('tr');
    for (const label of result.headers) {
      const th = element('th', label); th.scope = 'col'; headerRow.append(th);
    }
    thead.append(headerRow);
    table.append(thead);
    for (const [tag, rows] of [['tbody', result.rows], ['tfoot', [result.totals]]]) {
      const group = element(tag);
      for (const cells of rows) {
        const row = element('tr');
        cells.forEach((value, index) => {
          const cell = element(index === 0 ? 'th' : 'td', value);
          if (index === 0) cell.scope = 'row';
          row.append(cell);
        });
        group.append(row);
      }
      table.append(group);
    }
    scroll.append(table);
    content.append(scroll);
    const source = element('a', 'Open source PDF: ' + result.source.title);
    source.href = result.source.url;
    const paragraph = element('p'); paragraph.append(source); content.append(paragraph);
  }
  async function load() {
    const requestNumber = ++sequence;
    content.replaceChildren();
    setTabPercentages({});
    if (!token || expires <= Date.now()) {
      clearConnection();
      message('Connect your school Google account to read the latest MONTY summary.');
      return;
    }
    refresh.disabled = true;
    message('Checking year folders and reading the newest MONTY PDF...');
    try {
      const response = await fetch(host.dataset.api + host.dataset.discipline, {
        credentials: 'same-origin', cache: 'no-store', headers: { 'x-monty-drive-token': token }
      });
      const result = await response.json();
      if (requestNumber !== sequence) return;
      if (!response.ok) throw new Error(result.error || 'MONTY finance summary is unavailable. Retry or reconnect Google Drive.');
      if (expires <= Date.now()) throw new Error('Google Drive access expired. Connect your school account again.');
      render(result);
      setTabPercentages(result.percentages);
      message('Connected to Google Drive. Latest accessible MONTY summary loaded. Amounts and percentages are shown as reported, not recalculated.');
    } catch (error) {
      if (requestNumber !== sequence) return;
      content.replaceChildren();
      setTabPercentages({});
      message(error.message, true);
    } finally {
      if (requestNumber === sequence) refresh.disabled = !token || expires <= Date.now();
    }
  }
  async function prepare() {
    connect.disabled = true;
    try {
      const response = await fetch(host.dataset.api + 'config', { credentials: 'same-origin' });
      const config = await response.json();
      if (!response.ok) throw new Error(config.error || 'Google Drive setup is unavailable.');
      if (!globalThis.google?.accounts?.oauth2) {
        await new Promise((resolve, reject) => {
          const script = document.createElement('script');
          const timer = setTimeout(() => { script.remove(); reject(new Error('Google sign-in timed out. Retry.')); }, 20000);
          script.src = 'https://accounts.google.com/gsi/client';
          script.onload = () => { clearTimeout(timer); resolve(); };
          script.onerror = () => { clearTimeout(timer); script.remove(); reject(new Error('Google sign-in could not load. Retry.')); };
          document.head.append(script);
        });
      }
      client = globalThis.google.accounts.oauth2.initTokenClient({
        client_id: config.clientId, scope: config.scope, include_granted_scopes: false,
        callback: result => {
          clearConnection();
          const lifetime = Number(result.expires_in);
          if (result.error || !result.access_token || !Number.isFinite(lifetime) || lifetime <= 0 ||
              !globalThis.google.accounts.oauth2.hasGrantedAllScopes(result, 'https://www.googleapis.com/auth/drive.readonly')) {
            message('Google Drive permission was denied or expired. Connect your school account again.', true);
            return;
          }
          token = result.access_token;
          expires = Date.now() + lifetime * 1000;
          connect.textContent = 'Change Google account';
          expiryTimer = setTimeout(() => {
            clearConnection();
            message('Google Drive access expired. Connect your school account again.', true);
          }, lifetime * 1000);
          load();
        },
        error_callback: () => { clearConnection(); message('Google sign-in was closed or blocked. Retry connecting.', true); }
      });
      message('Connect the same school Google account you use for Learning Area Manager.');
    } catch (error) { message(error.message, true); }
    finally { connect.disabled = false; }
  }
  connect.addEventListener('click', () => {
    if (!client) { prepare(); return; }
    clearConnection();
    try { client.requestAccessToken({ prompt: 'select_account' }); }
    catch (error) { message('Google sign-in could not start: ' + error.message, true); }
  });
  refresh.addEventListener('click', load);
  function select(selected) {
    workspace.hidden = selected === 'sources';
    sources.hidden = selected !== 'sources';
    for (const tab of tabs) {
      const active = new URL(tab.href).searchParams.get('tab') === selected;
      tab.classList.toggle('is-active', active);
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    if (selected === 'sources') {
      sequence++;
      content.replaceChildren();
      return;
    }
    host.dataset.discipline = selected;
    heading.textContent = disciplines[selected];
    load();
  }
  for (const tab of tabs) tab.addEventListener('click', event => {
    const discipline = new URL(tab.href).searchParams.get('tab');
    if ((!Object.hasOwn(disciplines, discipline) && discipline !== 'sources') || event.button !== 0 ||
        event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, '', tab.href);
    select(discipline);
  });
  globalThis.addEventListener('popstate', () => {
    const discipline = new URL(location.href).searchParams.get('tab') || 'dtech';
    if (Object.hasOwn(disciplines, discipline) || discipline === 'sources') select(discipline);
    else location.reload();
  });
  globalThis.addEventListener('pageshow', event => { if (event.persisted && !workspace.hidden) load(); });
  prepare();
})();
