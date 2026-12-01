// The native sign-out navigation revokes the session before this document.
// Clear every portal's contact details and original photos before leaving it.
(() => {
  try {
    const binding = `gasket-offline-binding_${location.port || (location.protocol === 'https:' ? '443' : '80')}=`;
    if (!document.cookie.split(';').some(part => part.trim().startsWith(binding))) {
      for (const key of Object.keys(localStorage)) if (key.startsWith('gasket-offline-work:')) localStorage.removeItem(key);
    }
  } catch { /* The expired device binding also fences storage when it is unavailable. */ }
  const offline = typeof BroadcastChannel === 'function' ? new BroadcastChannel('gasket-offline-work') : null;
  offline?.postMessage('signout');
  offline?.close();
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('gasket-request-drafts'):null;
  channel?.postMessage('signout');
  const open=indexedDB.open('gasket-request-drafts',1);
  open.onupgradeneeded=()=>open.result.createObjectStore('drafts');
  const failed=()=>{document.querySelector('[role=status]').textContent='Signed out. Device drafts could not be cleared. Reload this page to try again.';channel?.close();};
  open.onerror=failed;
  open.onsuccess=()=>{
    const db=open.result,tx=db.transaction('drafts','readwrite');
    tx.objectStore('drafts').clear();
    tx.oncomplete=()=>{
      db.close();
      const clear=indexedDB.deleteDatabase('gasket-offline-work');
      clear.onsuccess=()=>{channel?.close();location.replace('/signin');};
      clear.onerror=clear.onblocked=failed;
    };
    tx.onerror=tx.onabort=()=>{db.close();failed();};
  };
})();
