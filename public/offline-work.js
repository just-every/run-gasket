(() => {
  const form = document.querySelector('[data-offline-enroll]');
  if (!form) return;
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const status = form.querySelector('[role=status]');
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const response = await fetch('/api/gasket/offline/enroll', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: form.elements.name.value }),
      });
      if (!response.ok) throw new Error();
      location.reload();
    } catch {
      status.textContent = 'This browser could not be enrolled. Reconnect or sign in again, then retry.';
      button.disabled = false;
    }
  });
})();
