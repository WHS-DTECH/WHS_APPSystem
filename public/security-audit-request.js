(() => {
  const button = document.getElementById('copy-audit-request');
  const request = document.getElementById('audit-request-text');
  const details = document.getElementById('audit-request-details');
  const status = document.getElementById('audit-request-status');

  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(request.value);
      status.textContent = 'Request copied. Paste it into your Copilot conversation; the audit has not started yet.';
    } catch {
      details.open = true;
      request.focus();
      request.select();
      status.textContent = 'Could not copy automatically. Copy the selected request and paste it into Copilot; the audit has not started yet.';
    }
  });
})();
