(() => {
  const prefix = 'gasket-offline-work:';
  const cookie = `gasket-offline-binding_${location.port || (location.protocol === 'https:' ? '443' : '80')}=`;
  const binding = () => document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(cookie))?.slice(cookie.length) ?? '';
  const key = work => prefix + work;
  const expired = pack => Date.now() >= pack.expiresAt || Date.now() < pack.downloadedAt - 300_000;
  const date = instant => new Date(instant).toLocaleString();

  function stored() {
    const device = binding();
    const records = [];
    let removedExpired = false;
    for (const name of Object.keys(localStorage).filter(name => name.startsWith(prefix))) {
      let record;
      try { record = JSON.parse(localStorage.getItem(name)); } catch { /* A damaged record is discarded below. */ }
      if (device && record?.pack?.device === device && !expired(record.pack)) records.push(record);
      else {
        removedExpired ||= Boolean(device && record?.pack?.device === device);
        localStorage.removeItem(name);
      }
    }
    return { records, removedExpired };
  }

  function save(record, previous = null) {
    const name = key(record.pack.workOrder);
    if (binding() !== record.pack.device || expired(record.pack)) return false;
    if (localStorage.getItem(name) !== (previous ? JSON.stringify(previous) : null)) return false;
    localStorage.setItem(name, JSON.stringify(record));
    return true;
  }

  function remove(record) {
    const name = key(record.pack.workOrder);
    if (localStorage.getItem(name) === JSON.stringify(record)) localStorage.removeItem(name);
  }

  async function request(action, body) {
    const response = await fetch(`/api/gasket/offline/${action}`, {
      cache: 'no-store', signal: AbortSignal.timeout(7000),
      ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    if (response.redirected) throw Object.assign(new Error('Sign-in required'), { status: 401 });
    if (response.ok) return response.json();
    const result = await response.json().catch(() => null);
    throw Object.assign(new Error(result?.error), { status: response.status, code: result?.error, detail: result?.detail });
  }

  async function cacheShell() {
    const registration = await navigator.serviceWorker.register('/offline-work-sw.js', { scope: '/offline-work.html' });
    if (registration.active) return;
    const worker = registration.installing || registration.waiting;
    if (!worker) throw new Error('Offline shell unavailable');
    await new Promise((resolve, reject) => {
      const check = () => {
        if (!['activated', 'redundant'].includes(worker.state)) return;
        worker.removeEventListener('statechange', check);
        if (worker.state === 'activated') resolve();
        else reject(new Error('Offline shell unavailable'));
      };
      worker.addEventListener('statechange', check);
      check();
    });
  }

  const enroll = document.querySelector('[data-offline-enroll]');
  enroll?.addEventListener('submit', async event => {
    event.preventDefault();
    const status = enroll.querySelector('[role=status]'), button = enroll.querySelector('button');
    button.disabled = true;
    try {
      const device = await request('enroll', { name: enroll.elements.name.value });
      if (binding() !== device.id) throw new Error('Browser cookies unavailable');
      location.reload();
    } catch {
      status.textContent = 'This browser could not be enrolled. Reconnect or sign in again, then retry.';
      button.disabled = false;
    }
  });

  const download = document.querySelector('[data-offline-download]');
  download?.addEventListener('click', async () => {
    const status = document.querySelector('[data-offline-download-status]');
    const workOrder = download.dataset.offlineDownload;
    if (!binding()) {
      status.textContent = 'Enroll this browser in Devices before downloading work.';
      return;
    }
    download.disabled = true;
    try {
      const previous = stored().records.find(record => record.pack.workOrder === workOrder);
      if (previous?.pending) {
        status.textContent = 'Open offline work to sync or remove the queued edits before replacing this download.';
        return;
      }
      status.textContent = 'Preparing the offline download…';
      await cacheShell();
      const pack = await request('download', { workOrder });
      if (!save({ pack }, previous)) throw new Error('Download changed');
      status.textContent = `Downloaded to this browser. Expires ${date(pack.expiresAt)}.`;
    } catch (error) {
      status.textContent = error.status === 401 || error.status === 403
        ? 'Device or work access is unavailable. Check Devices and the current assignment.'
        : 'Download could not be saved. Reconnect and try again.';
    } finally {
      download.disabled = false;
    }
  });

  const library = document.querySelector('[data-offline-library]');
  if (!library) return;

  const status = library.querySelector('[data-offline-status]'), content = library.querySelector('[data-offline-content]');
  const libraryDevice = binding();
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const button = (text, click) => {
    const control = element('button', text, 'gk-secondary');
    control.type = 'button';
    control.addEventListener('click', click);
    return control;
  };
  const choices = { pass: 'Pass', attention: 'Needs attention', fail: 'Fail' };
  const issues = {
    stale: 'This work or its meter history changed on the server. Open the current work to review these saved edits.',
    meter_went_backwards: 'This reading disagrees with the server meter history. The edit is still saved here.',
    offline_meter_time_required: 'The server has a different meter reading. Keep the server answer or record a new reading in the current work.',
    work_order_not_open: 'This work is no longer open for changes.',
    not_your_work: 'Your assignment to this work changed.',
    offline_download_already_synced: 'A different edit already synced from this download.',
    step_not_applicable: 'A checklist condition changed. Review the triggering answer before keeping a queued answer for that step.',
  };
  const lockText = 'Offline work locked. Downloads and queued edits were cleared from this browser.';
  let rendered = '', online = false, running = false, checkAgain = false, locked = false, editing = false, expiredNotice = false;

  function scaledReading(value) {
    const match = value.replaceAll(',', '').match(/^(-?)(\d{1,12})(?:\.(\d{1,6}))?$/);
    return match ? BigInt(`${match[1]}${match[2]}${(match[3] || '').padEnd(6, '0')}`) : null;
  }

  function lock() {
    locked = true;
    rendered = '';
    content.replaceChildren();
    content.hidden = true;
    status.textContent = lockText;
    if (!libraryDevice) return;
    for (const name of Object.keys(localStorage).filter(name => name.startsWith(prefix))) {
      let record;
      try { record = JSON.parse(localStorage.getItem(name)); } catch { continue; }
      if (record?.pack?.device === libraryDevice) remove(record);
    }
  }

  function show(records, message) {
    const snapshot = JSON.stringify(records);
    if (snapshot !== rendered) {
      rendered = snapshot;
      editing = false;
      content.replaceChildren(...records.map(checklist));
    }
    content.hidden = false;
    status.textContent = message || (expiredNotice ? 'Expired downloads and their queued edits were cleared.' : '') ||
      (records.length ? (online ? 'This browser is connected.' : 'Offline. Saved edits wait here until you reconnect.') : 'No work is downloaded to this browser.');
  }

  const canSync = record => record.pending && !record.issue && (!record.conflict || record.resolution);

  function reviewConflict(record, feedback, actions) {
    const { pack, pending, conflict, resolution, issue } = record;
    const waiting = resolution && !issue;
    const form = element('form', '', 'gk-form');
    form.append(element('h4', 'Checklist conflict'),
      element('p', `Compare the queued answers with work revision ${conflict.version}. Choose which answer to keep for each step.`));
    for (const [item, step] of pack.steps.entries()) {
      if (!pending.outcome[item] && !pending.value[item]) continue;
      const field = element('fieldset', '', 'gk-offline-step gk-offline-conflict');
      field.append(element('legend', step.text));
      for (const [choice, result] of [
        ['queued', { outcome: pending.outcome[item], value: pending.value[item], note: pending.note[item] }],
        ['server', conflict.results.find(answer => answer.item === item)],
      ]) {
        const label = element('label');
        const radio = element('input');
        radio.type = 'radio';
        radio.name = `decision-${item}`;
        radio.value = choice;
        radio.required = true;
        radio.disabled = Boolean(waiting);
        radio.checked = resolution?.decisions[item] === choice;
        const answer = result?.value
          ? [result.value, step.unit].filter(Boolean).join(' ')
          : choices[result?.outcome] ?? 'No answer';
        const copy = element('span');
        copy.append(element('strong', choice === 'queued' ? 'Keep queued answer' : 'Keep server answer'), element('span', answer));
        if (result?.note) copy.append(element('span', result.note));
        label.append(radio, copy);
        field.append(label);
      }
      form.append(field);
    }
    if (!waiting) {
      const submit = element('button', 'Save resolution');
      submit.type = 'submit';
      actions.prepend(submit);
    }
    form.addEventListener('submit', event => {
      event.preventDefault();
      const data = new FormData(form);
      const decisions = pack.steps.map((_, item) => data.get(`decision-${item}`) ?? '');
      if (save({ pack, pending, conflict, resolution: { reviewedVersion: conflict.version, decisions } }, record)) void refresh();
      else feedback.textContent = 'This download changed in another tab or expired. Reopen it to review the current conflict.';
    });
    form.append(actions);
    return form;
  }

  function checklist(record) {
    const { pack, pending, accepted, issue, conflict, resolution, sent } = record;
    const edits = pending ?? accepted;
    const card = element('section', '', 'gk-card');
    const link = element('a', 'Open current work');
    link.href = `/app/work/${encodeURIComponent(pack.workOrder)}`;
    const expiry = element('p', 'Expires ');
    const time = element('time', date(pack.expiresAt));
    time.dateTime = new Date(pack.expiresAt).toISOString();
    expiry.append(time);
    card.append(element('h2', `WO-${String(pack.number).padStart(4, '0')} · ${pack.title}`), expiry);
    if (pack.description) card.append(element('p', pack.description));
    card.append(element('h3', `${pack.checklist} · revision ${pack.checklistRevision}`));
    const feedback = element('p', issue || (resolution ? 'Resolution saved on this browser. Waiting to sync.'
      : conflict ? 'Work changed on the server. Your queued edits are still saved here.'
      : sent ? 'Waiting for the server to confirm these edits. Retry sync to recover the confirmation.'
      : pending ? 'Edits saved on this browser. Waiting to sync.'
      : accepted ? 'Synced. Download current work to make another offline edit.' : 'Ready for offline edits.'));
    feedback.setAttribute('role', 'status');
    card.append(feedback);
    const actions = element('div', '', 'gk-actions');
    if (canSync(record)) actions.append(button(resolution ? 'Sync resolution' : 'Sync queued edits', () => { editing = false; void refresh(); }));
    actions.append(link, button('Remove download', () => {
      if (pending && !confirm('Remove this download and discard its queued edits?')) return;
      remove(record);
      void refresh();
    }));
    if (conflict) {
      card.append(reviewConflict(record, feedback, actions));
      return card;
    }
    const form = element('form', '', 'gk-form');
    const answers = pack.steps.map((step, index) => {
      const base = pack.results.find(result => result.item === index);
      const heading = element('legend', step.text);
      const field = element('fieldset', '', 'gk-offline-step');
      field.append(heading);
      form.append(field);
      if (step.kind === 'photo') {
        field.append(element('p', 'Attach the required photo from the connected work order.'));
        return { step, field, base };
      }
      const check = !step.kind || step.kind === 'check';
      const options = check ? Object.entries(choices) : step.options?.map(option => [option, option]);
      const input = element(options ? 'select' : 'input');
      const label = element('label', check ? 'Result' : step.unit ? `Reading (${step.unit})` : 'Answer');
      if (options) {
        for (const [value, text] of [['', 'Choose an answer'], ...options]) input.add(new Option(text, value));
      } else {
        input.maxLength = 1000;
        if (step.kind === 'number') input.inputMode = 'decimal';
      }
      const prior = (check ? base?.outcome : base?.value) ?? '';
      const edited = check ? edits?.outcome[index] : edits?.value[index];
      input.value = edited || prior;
      const note = element('input'), noteLabel = element('label', 'Note');
      note.maxLength = 1000;
      note.value = edited ? edits.note[index] : base?.note ?? '';
      if (step.min !== undefined || step.max !== undefined) field.append(element('p', `Limits ${step.min ?? 'open'} to ${step.max ?? 'open'}`));
      label.append(input);
      noteLabel.append(note);
      field.append(label, noteLabel);
      const answer = { step, field, base, input, note, check, prior, capturedAt: edits?.capturedAt?.[index] ?? '' };
      if (step.meter) input.addEventListener('input', () => {
        answer.capturedAt = input.value.trim() ? String(Date.now()) : '';
      });
      return answer;
    });
    function conditions() {
      const given = new Map();
      for (const { step, field, input, prior } of answers) {
        field.hidden = Boolean(step.when && given.get(step.when.step) !== step.when.is);
        if (field.hidden || !input) continue;
        const value = input.value.trim() || prior;
        if (step.kind !== 'number') { given.set(step.key, value); continue; }
        const reading = scaledReading(value);
        if (reading === null) continue;
        const outside = (step.min !== undefined && reading < scaledReading(step.min)) || (step.max !== undefined && reading > scaledReading(step.max));
        given.set(step.key, outside ? 'fail' : 'pass');
      }
    }
    conditions();
    const editable = !accepted && !sent;
    if (!editable) for (const { input, note } of answers) { if (input) input.disabled = note.disabled = true; }
    form.addEventListener('input', () => { editing = true; conditions(); });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!editable) return;
      const queued = { outcome: [], value: [], note: [], capturedAt: [] };
      for (const { field, input, note, check, prior, base, capturedAt } of answers) {
        const value = input?.value.trim() || '';
        const details = note?.value.trim() || '';
        const changed = !field.hidden && value && (value !== prior || details !== (base?.note ?? '') || capturedAt);
        queued.outcome.push(changed && check ? value : '');
        queued.value.push(changed && !check ? value : '');
        queued.note.push(changed ? details : '');
        queued.capturedAt.push(changed ? capturedAt : '');
      }
      if (![...queued.outcome, ...queued.value].some(Boolean)) {
        feedback.textContent = 'Change an answer or its note before saving an edit.';
        return;
      }
      editing = false;
      const kept = save({ pack, pending: queued }, record);
      void refresh(kept ? '' : 'This download changed in another tab or expired. Review it before saving again.');
    });
    if (editable) {
      const saveButton = element('button', 'Save checklist edits');
      saveButton.type = 'submit';
      actions.prepend(saveButton);
    }
    form.append(actions);
    card.append(form);
    return card;
  }

  function read() {
    const result = stored();
    expiredNotice ||= result.removedExpired;
    return result.records;
  }

  async function refresh(message = '', checkConnection = true) {
    if (locked) return;
    if (binding() !== libraryDevice) { lock(); return; }
    if (running) { checkAgain ||= checkConnection; return; }
    running = true;
    try {
      const records = read();
      if (!records.length) { show(records, message); return; }
      if (checkConnection) {
        online = false;
        if (navigator.onLine) {
          try {
            const current = await request('device');
            if (current.id !== libraryDevice || binding() !== libraryDevice) { lock(); return; }
            online = true;
          } catch (error) {
            if ([401, 403, 404].includes(error.status)) { lock(); return; }
          }
        }
      }
      if (locked) return;
      if (binding() !== libraryDevice) { lock(); return; }
      show(read(), message);
      if (!checkConnection || !online || editing) return;
      for (let record of read().filter(canSync)) {
        if (locked) return;
        if (binding() !== libraryDevice) { lock(); return; }
        if (editing) break;
        // If the server commits but the reply is lost, retries must send the
        // same answers. Persist the lock before sending anything to the server.
        if (!record.sent) {
          const sending = { ...record, sent: true };
          if (!save(sending, record)) continue;
          record = sending;
          show(read(), message);
        }
        try {
          const { pack, pending, conflict, resolution } = record;
          await request('sync', { download: pack.id, ...pending, ...resolution });
          const accepted = resolution
            ? Object.fromEntries(Object.entries(pending).map(([name, values]) => [name,
              values.map((value, item) => resolution.decisions[item] === 'queued' ? value : '')]))
            : pending;
          if (!locked) save({ pack: conflict ? { ...pack, results: conflict.results } : pack, accepted }, record);
        } catch (error) {
          if (error.status === 401 || error.code === 'offline_device_unavailable' || error.code === 'access_ended' || error.code === 'site_not_found') { lock(); return; }
          if (error.code === 'offline_download_expired') {
            remove(record);
            expiredNotice = true;
          } else if (error.code === 'offline_checklist_conflict') {
            save({ pack: record.pack, pending: record.pending, conflict: error.detail }, record);
          } else if (error.status >= 400 && error.status < 500 && error.status !== 429) {
            save({ ...record, sent: false, issue: issues[error.code] || 'Sync was refused. These edits are still saved here.' }, record);
          } else {
            message = 'Sync could not be confirmed. The queued edits are still saved here.';
          }
        }
      }
      if (locked) return;
      if (binding() !== libraryDevice) { lock(); return; }
      if (!editing) show(read(), message);
    } catch {
      content.hidden = true;
      status.textContent = 'This browser could not access its offline storage.';
    } finally {
      running = false;
      if (checkAgain) { checkAgain = false; void refresh(); }
    }
  }

  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('gasket-offline-work') : null;
  if (channel) channel.onmessage = event => { if (event.data === 'signout') void refresh('', false); };
  addEventListener('online', () => { content.hidden = true; void refresh(); });
  addEventListener('offline', () => { online = false; void refresh('', false); });
  addEventListener('pagehide', () => { content.hidden = true; });
  addEventListener('pageshow', () => void refresh());
  addEventListener('storage', event => { if (event.key === null || event.key.startsWith(prefix)) void refresh(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
  setInterval(() => void refresh('', false), 1000);
  setInterval(() => { if (navigator.onLine && !document.hidden) void refresh(); }, 15000);
  void refresh();
})();
