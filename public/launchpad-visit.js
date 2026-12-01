fetch('/launchpad/visit', {
  method: 'POST',
  credentials: 'same-origin',
  headers: { 'Content-Type': 'application/json' },
  body: '{}',
  keepalive: true
}).then(response => {
  if (!response.ok) console.error('Launchpad visit could not be recorded:', response.status);
}).catch(error => {
  console.error('Launchpad visit could not be recorded:', error);
});
