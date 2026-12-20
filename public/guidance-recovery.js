(() => {
  const button = document.getElementById('guidance-generate-key');
  const input = document.getElementById('guidance-recovery-key');
  const form = document.getElementById('guidance-backup-form');
  if (!button || !input || !form) return;
  button.addEventListener('click', () => {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    input.value = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
    form.querySelector('input[name="saved"]').checked = false;
    input.select();
  });
})();
