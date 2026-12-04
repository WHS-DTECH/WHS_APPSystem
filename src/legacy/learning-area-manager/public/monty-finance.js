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
  const strandPanel = document.getElementById('la-strand-panel');
  const strandBudget = document.getElementById('la-strand-budget');
  const strandHeading = document.getElementById('la-strand-heading');
  const overviewApi = host.dataset.overviewApi;
  const disciplines = { dtech: 'DTECH', text: 'TEXT', food: 'FOOD', wood: 'WOOD' };
  let connected = false, csrf = '', sequence = 0;
  let temporaryClient, temporaryToken = '', temporaryExpires = 0, expiryTimer, setupNotice = '';
  let selectedStrandButton;

  function message(text, error = false) {
    status.textContent = text + (setupNotice ? ' ' + setupNotice : '');
    status.setAttribute('role', error ? 'alert' : 'status');
  }
  function setTabPercentages(percentages) {
    if (!percentages || typeof percentages !== 'object' || Array.isArray(percentages)) {
      throw new Error('The MONTY tab percentages could not be verified.');
    }
    for (const discipline of Object.keys(disciplines)) {
      const percentage = percentages[discipline];
      if (percentage !== undefined && percentage !== '' &&
          (typeof percentage !== 'string' || !/^-?\d+(?:\.\d{1,2})?$/.test(percentage))) {
        throw new Error('The MONTY tab percentages could not be verified.');
      }
    }
    for (const tab of tabs) {
      const discipline = new URL(tab.href).searchParams.get('tab');
      if (!Object.hasOwn(disciplines, discipline)) continue;
      const percentage = percentages[discipline];
      tab.textContent = disciplines[discipline] +
        (percentage !== undefined && percentage !== '' ? ` ${percentage}%` : '');
    }
    if (strandBudget) {
      const percentage = percentages[host.dataset.discipline];
      strandBudget.textContent = 'Budgets - ' +
        (percentage !== undefined && percentage !== '' ? percentage + '%' : '% unavailable');
    }
  }
  function clearConnection() {
    connected = false;
    temporaryToken = '';
    temporaryExpires = 0;
    clearTimeout(expiryTimer);
    sequence++;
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
    if (!overviewApi) content.append(element('h4', result.heading));
    content.append(element('p', `${result.period}. Received ${result.source.receivedDate}; year folder ${result.source.year}.`));
    if (!overviewApi) {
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
    }
    const source = element('a', 'Open source PDF: ' + result.source.title);
    source.href = result.source.url;
    const paragraph = element('p'); paragraph.append(source); content.append(paragraph);
  }
  async function load() {
    const requestNumber = ++sequence;
    content.replaceChildren();
    setTabPercentages({});
    if (strandPanel?.hidden) return;
    if (!connected || (temporaryToken && temporaryExpires <= Date.now())) {
      clearConnection();
      message('Connect your school Google account to read the latest MONTY summary.');
      return;
    }
    refresh.disabled = true;
    message('Checking year folders and reading the newest MONTY PDF...');
    let reconnectRequired = false;
    try {
      const response = await fetch(overviewApi || host.dataset.api + host.dataset.discipline, {
        credentials: 'same-origin', cache: 'no-store',
        ...(temporaryToken ? { headers: { 'x-monty-drive-token': temporaryToken } } : {})
      });
      const result = await response.json();
      if (requestNumber !== sequence) return;
      if (temporaryToken && temporaryExpires <= Date.now()) {
        reconnectRequired = true;
        throw new Error('Google Drive access expired. Connect your school account again.');
      }
      if (!response.ok) {
        reconnectRequired = response.status === 409;
        throw new Error(result.error || 'MONTY finance summary is unavailable. Retry or reconnect Google Drive.');
      }
      render(result);
      setTabPercentages(result.percentages);
      message('Connected to Google Drive. Latest accessible MONTY summary loaded. Amounts and percentages are shown as reported, not recalculated.');
    } catch (error) {
      if (requestNumber !== sequence) return;
      content.replaceChildren();
      setTabPercentages({});
      if (reconnectRequired) clearConnection();
      message(error.message, true);
    } finally {
      if (requestNumber === sequence) refresh.disabled = !connected;
    }
  }
  async function prepareTemporary(config) {
    setupNotice = config.notice;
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
    temporaryClient = globalThis.google.accounts.oauth2.initTokenClient({
      client_id: config.clientId, scope: config.scope, include_granted_scopes: false,
      callback: result => {
        clearConnection();
        const lifetime = Number(result.expires_in);
        if (result.error || !result.access_token || !Number.isFinite(lifetime) || lifetime <= 0 ||
            !globalThis.google.accounts.oauth2.hasGrantedAllScopes(result, 'https://www.googleapis.com/auth/drive.readonly')) {
          message('Google Drive permission was denied or expired. Connect your school account again.', true);
          return;
        }
        temporaryToken = result.access_token;
        temporaryExpires = Date.now() + lifetime * 1000;
        connected = true;
        connect.textContent = 'Reconnect Google Account';
        expiryTimer = setTimeout(() => {
          clearConnection();
          message('Google Drive access expired. Connect your school account again.', true);
        }, lifetime * 1000);
        load();
      },
      error_callback: () => { clearConnection(); message('Google sign-in was closed or blocked. Retry connecting.', true); }
    });
    message('Connect the same school Google account you use for Learning Area Manager.');
  }
  async function prepare() {
    connect.disabled = true;
    try {
      const response = await fetch(host.dataset.api + 'config', { credentials: 'same-origin' });
      const config = await response.json();
      if (!response.ok) throw new Error(config.error || 'Google Drive setup is unavailable.');
      if (config.mode === 'temporary') {
        await prepareTemporary(config);
        return;
      }
      if (config.mode !== 'persistent' || typeof config.connected !== 'boolean' || typeof config.csrf !== 'string' || !config.csrf) {
        throw new Error('Your Google connection status could not be verified. Reload the page.');
      }
      csrf = config.csrf;
      connected = config.connected;
      connect.textContent = connected ? 'Reconnect Google Account' : 'Connect Google Drive';
      if (connected) await load();
      else message('Connect the same school Google account you use for Learning Area Manager. Your connection will be remembered.');
    } catch (error) { message(error.message, true); }
    finally { connect.disabled = false; }
  }
  connect.addEventListener('click', async () => {
    if (temporaryClient) {
      clearConnection();
      try { temporaryClient.requestAccessToken({ prompt: 'select_account' }); }
      catch (error) { message('Google sign-in could not start: ' + error.message, true); }
      return;
    }
    if (!csrf) { await prepare(); return; }
    connect.disabled = true;
    try {
      const response = await fetch(host.dataset.api + 'connect', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'x-monty-csrf': csrf },
        body: JSON.stringify(overviewApi ? { tab: host.dataset.discipline, returnTo: 'strands' } :
          { tab: new URL(location.href).searchParams.get('tab') || 'dtech' })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Google sign-in could not start. Please retry.');
      const url = new URL(result.url);
      if (url.origin !== 'https://accounts.google.com' || url.pathname !== '/o/oauth2/v2/auth') {
        throw new Error('Google returned an invalid sign-in address. Please retry.');
      }
      location.assign(url.href);
    } catch (error) { message(error.message, true); }
    finally { connect.disabled = false; }
  });
  refresh.addEventListener('click', load);
  if (strandPanel) {
    const buttons = document.querySelectorAll('[data-strand]');
    const close = document.getElementById('la-strand-close');
    const main = strandPanel.closest('main');
    function openStrand(button) {
      const staffPanel = document.getElementById('la-checklist-panel');
      const staffClose = document.getElementById('la-checklist-close');
      if (staffClose?.disabled) return;
      if (staffPanel && !staffPanel.hidden) staffClose.click();
      selectedStrandButton = button;
      host.dataset.discipline = button.dataset.strand;
      strandHeading.textContent = disciplines[host.dataset.discipline] + ' Strand Overview';
      strandBudget.href = host.dataset.budgetUrl + '?tab=' + host.dataset.discipline;
      for (const row of buttons) row.setAttribute('aria-expanded', String(row === button));
      strandPanel.hidden = false;
      main.classList.add('la-strand-open');
      strandHeading.focus();
      load();
    }
    for (const button of buttons) button.addEventListener('click', () => openStrand(button));
    close.addEventListener('click', () => {
      ++sequence;
      strandPanel.hidden = true;
      main.classList.remove('la-strand-open');
      selectedStrandButton?.setAttribute('aria-expanded', 'false');
      selectedStrandButton?.focus();
    });
    strandPanel.addEventListener('keydown', event => {
      if (event.key === 'Escape') close.click();
    });
    const selected = new URL(location.href).searchParams.get('strand');
    const initial = [...buttons].find(button => button.dataset.strand === selected);
    if (initial) openStrand(initial);
  }
  function select(selected) {
    workspace.hidden = selected === 'sources';
    sources.hidden = selected !== 'sources';
    for (const tab of tabs) {
      const active = new URL(tab.href).searchParams.get('tab') === selected;
      tab.classList.toggle('is-active', active);
      if (active) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    if (selected === 'sources') return;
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
    if (overviewApi) return;
    const discipline = new URL(location.href).searchParams.get('tab') || 'dtech';
    if (Object.hasOwn(disciplines, discipline) || discipline === 'sources') select(discipline);
    else location.reload();
  });
  globalThis.addEventListener('pageshow', event => {
    if (event.persisted && (strandPanel ? !strandPanel.hidden : !workspace.hidden)) load();
  });
  prepare();
})();
