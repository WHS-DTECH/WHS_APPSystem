'use strict';

(() => {
  const form = document.getElementById('parent-preview-form');
  const email = document.getElementById('parent-preview-email');
  const status = document.getElementById('parent-preview-status');
  const select = document.getElementById('parent-preview-select');
  const account = document.getElementById('parent-account');
  const tiles = document.getElementById('parent-dashboard-tiles');
  const dashboardStatus = document.getElementById('parent-dashboard-status');
  const reportView = document.getElementById('parent-report-view');
  const reports = document.getElementById('parent-reports');
  const reportList = document.getElementById('parent-report-list');
  const content = document.getElementById('audience-content');
  const settings = document.getElementById('parent-settings');
  const output = document.createElement('p');
  output.setAttribute('role', 'status');
  dashboardStatus.append(output);
  let baseUrl;
  const viewer = content ? window.createInternationalContentViewer({
    baseUrl: () => baseUrl, sharedMapUrl: '/international-parent-view/shared-map'
  }) : null;

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    status.textContent = 'Opening Parent View...';
    try {
      const response = await fetch('/international-parent-view/select', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.value })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Parent View could not be opened.');
      if (!/^[0-9a-f]{64}$/.test(result.token) || typeof result.email !== 'string' || typeof result.verified !== 'boolean') {
        throw new Error('Parent View returned an invalid response.');
      }
      baseUrl = `/international-parent-view/data/${result.token}`;
      document.getElementById('parent-email-display').textContent = `Read-only Parent View: ${result.email}`;
      document.getElementById('parent-signout').textContent = 'Choose another parent';
      document.getElementById('parent-signout').hidden = false;
      document.getElementById('parent-verification').hidden = result.verified;
      document.getElementById('parent-send-verification').hidden = true;
      document.getElementById('parent-check-verification').hidden = true;
      document.getElementById('parent-load-reports').disabled = !result.verified;
      if (!result.verified) {
        for (const button of document.querySelectorAll('[data-parent-content]')) {
          button.disabled = button.dataset.parentContent !== 'map';
        }
        output.textContent = 'This parent email is not verified; reports and other content are unavailable.';
      } else {
        for (const button of document.querySelectorAll('[data-parent-content]')) {
          button.disabled = button.dataset.parentContent !== 'map' && tiles.dataset.contentEnabled !== 'true';
        }
      }
      select.hidden = true;
      account.hidden = false;
      document.body.classList.add('international-parent-signed-in');
    } catch (error) {
      status.textContent = error.message || 'Parent View could not be opened.';
    } finally {
      button.disabled = false;
    }
  });
  document.getElementById('parent-signout').addEventListener('click', () => location.reload());
  document.getElementById('parent-open-settings').addEventListener('click', () => {
    tiles.hidden = true;
    settings.hidden = false;
  });
  document.getElementById('parent-close-settings').addEventListener('click', () => {
    const language = document.getElementById('audience-content-language');
    if (language && viewer) {
      language.value = document.getElementById('languageSwitcher').value;
      viewer.reset();
    }
    settings.hidden = true;
    tiles.hidden = false;
  });
  for (const button of document.querySelectorAll('[data-parent-content]')) {
    button.addEventListener('click', () => {
      if (!viewer || button.disabled) return;
      const kind = document.getElementById('audience-content-kind');
      kind.value = button.dataset.parentContent;
      kind.dispatchEvent(new Event('change'));
      const headings = { information: 'Information', calendar: 'Event Calendar', activities: 'Activities', map: 'School Map' };
      document.getElementById('audience-content-heading').textContent = headings[kind.value];
      tiles.hidden = true;
      content.hidden = false;
      document.getElementById('audience-content-form').requestSubmit();
    });
  }
  document.getElementById('parent-content-back')?.addEventListener('click', () => {
    content.hidden = true;
    viewer.reset();
    tiles.hidden = false;
  });
  document.getElementById('parent-reports-back').addEventListener('click', () => {
    reportView.hidden = true;
    reports.hidden = true;
    reportList.replaceChildren();
    tiles.hidden = false;
  });
  document.getElementById('parent-load-reports').addEventListener('click', async () => {
    tiles.hidden = true;
    reportView.hidden = false;
    reports.hidden = true;
    reportList.replaceChildren();
    output.textContent = 'Loading reports...';
    try {
      const response = await fetch(`${baseUrl}/reports`, { credentials: 'same-origin', cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Reports could not be loaded.');
      if (!Array.isArray(result.reports)) throw new Error('Invalid reports response.');
      window.renderInternationalParentReports(reportList, result.reports);
      reports.hidden = false;
      output.textContent = result.reports.length ? 'Submitted reports loaded.' : 'No submitted reports are available.';
    } catch (error) {
      output.textContent = error.message || 'Reports could not be loaded.';
    }
  });
})();
