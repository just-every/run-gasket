(() => {
  const download = document.querySelector('[data-offline-download]');
  const workspace = document.querySelector('[data-offline-work]');
  if (!download && !workspace) return;

  const status = (download || workspace).querySelector('[role=status]');
  const report = text => { status.textContent = text; };
  const content = workspace?.querySelector('[data-offline-content]');
  const shell = '/app/work/offline';
  const checklistUrl = id => '/api/gasket/work/' + encodeURIComponent(id) + '/offline-checklist';
  const offlineUrl = id => shell + '?work=' + encodeURIComponent(id);
  const selected = location.pathname === shell
    ? new URLSearchParams(location.search).get('work')
    : location.pathname.split('/').pop();
  const cookie = 'gasket-draft-signout_' + (location.port || (location.protocol === 'https:' ? '443' : '80')) + '=';
  const generation = () => document.cookie.split(';').map(part => part.trim())
    .find(part => part.startsWith(cookie))?.slice(cookie.length) || '';
  const openedGeneration = generation();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('gasket-offline-work') : null;
  const signout = typeof BroadcastChannel === 'function' ? new BroadcastChannel('gasket-request-drafts') : null;
  let db, scope, connection, pack, invalidated = false, syncing = false, saving = Promise.resolve();

  function invalidate() {
    invalidated = true;
    db?.close();
    content?.replaceChildren();
    if (download) download.hidden = true;
    report('Sign in online to open offline checklists.');
  }

  function current() {
    if (generation() !== openedGeneration) invalidate();
    return !invalidated;
  }

  if (!('indexedDB' in window) || !('serviceWorker' in navigator)) {
    report('This browser does not support offline checklists.');
    return;
  }

  signout?.addEventListener('message', event => {
    if (event.data === 'signout') invalidate();
  });
  channel?.addEventListener('message', event => {
    if (scope && event.data !== scope) invalidate();
  });

  async function openStore() {
    db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('gasket-offline-work', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('jobs');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    db.onversionchange = invalidate;
    db.onclose = invalidate;
  }

  // Resolve after the IDB transaction completes, including quota/write failures.
  function transaction(mode, run) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('jobs', mode, { durability: 'strict' });
      let result;
      run(tx.objectStore('jobs'), value => { result = value; });
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
    });
  }

  const read = key => transaction('readonly', (store, done) => {
    const get = store.get(key);
    get.onsuccess = () => done(get.result);
  });
  const active = '$active';
  const packKey = id => [scope, id];

  async function connect() {
    if (!current()) return false;
    let response;
    try {
      response = await fetch('/api/gasket/offline-work-context', { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    } catch {
      const remembered = await read(active);
      if (!current()) return false;
      if (remembered?.generation !== openedGeneration || (scope && remembered.scope !== scope)) {
        content?.replaceChildren();
        report('Connect and sign in to open downloaded jobs.');
        return false;
      }
      scope = remembered.scope;
      connection = 'offline';
      return true;
    }
    if (!current()) return false;
    if (!response.ok) {
      connection = 'denied';
      content?.replaceChildren();
      report('Sign in with work access to open your offline checklists.');
      return false;
    }
    const visible = (await response.json()).scope;
    if (!current()) return false;
    if (scope && scope !== visible) {
      invalidate();
      return false;
    }
    await transaction('readwrite', (store, done) => {
      const get = store.get(active);
      get.onsuccess = () => {
        if (!current()) return;
        const previous = get.result;
        if (previous?.generation !== openedGeneration) store.clear();
        store.put({ generation: openedGeneration, scope: visible }, active);
        done(previous?.scope);
      };
    }).then(previous => {
      if (previous !== visible) channel?.postMessage(visible);
    });
    scope = visible;
    connection = 'online';
    return current();
  }

  // Recheck the account and the last local write inside the transaction so a
  // second tab cannot overwrite a newer draft, or revive one after sign-out.
  async function changePack(id, mutate) {
    if (!current() || !scope) throw new Error('account_changed');
    const next = await transaction('readwrite', (store, done) => {
      const identity = store.get(active);
      identity.onsuccess = () => {
        if (!current() || identity.result?.scope !== scope || identity.result?.generation !== openedGeneration) return;
        const get = store.get(packKey(id));
        get.onsuccess = () => {
          if (!current()) return;
          const previous = get.result;
          const value = mutate(previous);
          if (value === undefined) return;
          if (value === previous) return done({ pack: previous });
          if (value === null) store.delete(packKey(id));
          else store.put({ ...value, stamp: crypto.randomUUID() }, packKey(id));
          const written = store.get(packKey(id));
          written.onsuccess = () => done({ pack: written.result });
        };
      };
    });
    if (!next || !current()) throw new Error('draft_changed');
    return next.pack;
  }

  const update = (id, stamp, fields) => changePack(id, old => old?.stamp === stamp
    ? fields === null ? null : { ...old, ...fields }
    : undefined);

  async function installWorker() {
    const registration = await navigator.serviceWorker.register('/offline-work-sw.js', { scope: '/app/work/' });
    const worker = registration.installing || registration.waiting;
    if (worker && worker.state !== 'activated') await new Promise((resolve, reject) => {
      function check() {
        if (!['activated', 'redundant'].includes(worker.state)) return;
        worker.removeEventListener('statechange', check);
        if (worker.state === 'activated') resolve();
        else reject(new Error('worker_unavailable'));
      }
      worker.addEventListener('statechange', check);
      check();
    });
    if (!registration.active) throw new Error('worker_unavailable');
  }

  async function prepareDownload() {
    const id = download.dataset.offlineDownload;
    const button = download.querySelector('button');
    const link = download.querySelector('a');
    download.hidden = false;
    button.disabled = true;
    try {
      if (await connect()) link.hidden = !(await read(packKey(id)));
    } finally {
      button.disabled = !current();
    }
    button.addEventListener('click', async () => {
      button.disabled = true;
      report('Downloading checklist…');
      try {
        if (!await connect() || connection !== 'online') {
          report('Connect to download this checklist.');
          return;
        }
        const response = await fetch(checklistUrl(id), { cache: 'no-store' });
        if (!response.ok) {
          report('This checklist is no longer available to download.');
          return;
        }
        const data = await response.json();
        if (data.scope !== scope) return invalidate();
        await installWorker();
        const kept = await changePack(id, old => old?.draft || old?.pending ? old : { data });
        link.hidden = false;
        report(kept.draft || kept.pending
          ? 'This device already has unsynced answers. Open the offline checklist to review them.'
          : 'Downloaded. You can open this checklist without a connection.');
      } catch {
        if (current()) report('Could not download the checklist. Retry while connected.');
      } finally {
        button.disabled = !current();
      }
    });
  }

  function element(tag, text, attributes = {}) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
  }

  const action = (text, options = {}) => element('button', text, { type: 'button', ...options });
  const orderNumber = data => 'WO-' + String(data.number).padStart(4, '0');
  const outcomeLabel = { pass: 'Pass', attention: 'Needs attention', fail: 'Fail' };
  const initialAnswer = (step, result) => ({
    outcome: step.kind === 'check' ? result?.outcome ?? '' : '',
    value: result?.value ?? '',
    note: result?.note ?? '',
  });
  const editable = step => step.kind !== 'photo';

  // Conditions use the same exact decimal scale and inclusive limits as the
  // server. The result endpoint still validates every answer on replay.
  function decimal(value) {
    const text = value.trim().replace(/,/g, '');
    if (!/^-?\d{1,12}(\.\d{1,6})?$/.test(text)) return null;
    const [whole, fraction = ''] = text.replace('-', '').split('.');
    const scaled = BigInt(whole + fraction.padEnd(6, '0'));
    return text.startsWith('-') ? -scaled : scaled;
  }

  function outcomeOf(step, answer) {
    const value = answer.value.trim();
    if (step.kind === 'check') return answer.outcome;
    if (!value) return '';
    if (step.kind === 'option') return step.failOn?.includes(value) ? 'fail' : 'pass';
    if (step.kind === 'text') return 'pass';
    const number = decimal(value);
    if (number === null) return '';
    const outside = (step.min !== undefined && number < decimal(step.min))
      || (step.max !== undefined && number > decimal(step.max));
    return outside ? 'fail' : 'pass';
  }

  function applicable(steps, answers) {
    const enabled = [];
    for (const [index, step] of steps.entries()) {
      if (!step.when) {
        enabled[index] = true;
        continue;
      }
      const parent = steps.findIndex(earlier => earlier.key === step.when.step);
      const answer = answers[parent];
      enabled[index] = Boolean(enabled[parent] && (
        steps[parent].kind === 'option' ? answer.value : outcomeOf(steps[parent], answer)
      ) === step.when.is);
    }
    return enabled;
  }

  function message(job) {
    if (job.blocked) return job.blocked;
    if (job.pending) return 'Saved on this device · Waiting to sync';
    if (job.draft) return 'Draft saved on this device · Choose Save results to queue it';
    if (job.synced) return 'Synced';
    return 'Downloaded to this device';
  }

  const refusal = {
    stale: 'Sync conflict. The server job or meter changed. Your answers and notes are still on this device.',
    meter_went_backwards: 'Sync conflict. This reading disagrees with the server meter history. Your draft is still on this device.',
    work_order_not_open: 'Sync conflict. This job is closed for editing. Your draft is still on this device.',
    not_your_work: 'Sync refused. This job is no longer assigned to you. Your draft is still on this device.',
    offline_scope_changed: 'Sync refused. Sign in with the account that downloaded this checklist.',
  };

  async function replay() {
    if (!pack?.pending || pack.blocked || syncing || connection !== 'online' || !current()) return;
    syncing = true;
    const sent = pack;
    report('Syncing checklist…');
    try {
      const response = await fetch(checklistUrl(sent.data.id), {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(sent.pending.body), signal: AbortSignal.timeout(15_000),
      });
      if (!current()) return;
      if (response.status >= 500 || response.status === 429) {
        report('Sync not confirmed · Your draft is still on this device. Try Sync now.');
        return;
      }
      const result = await response.json();
      if (!response.ok) {
        const access = response.status === 401 || response.status === 403;
        const blocked = refusal[result.error] || (access
          ? 'Sync refused. Check your sign-in or work access. Your draft is still on this device.'
          : 'Sync refused. Check the answers before saving again. Your draft is still on this device.');
        pack = await update(sent.data.id, sent.stamp, {
          blocked, pending: refusal[result.error] || access ? sent.pending : null,
        });
      } else {
        const data = { ...sent.data, version: result.version };
        const results = new Map(data.results.map(row => [row.item, row]));
        for (const item of sent.pending.items) {
          const answer = sent.draft[item];
          const step = data.steps[item];
          results.set(item, { item, outcome: outcomeOf(step, answer), value: answer.value.trim(), note: answer.note.trim() });
        }
        data.results = [...results.values()];
        pack = await update(sent.data.id, sent.stamp, { data, pending: null, draft: null, blocked: null, synced: true });
      }
      renderPack();
    } catch (error) {
      if (!current()) return;
      if (error.message === 'draft_changed') {
        report('This checklist changed in another tab. Reopen it to see the latest device copy.');
      } else {
        report('Sync not confirmed · Your draft is still on this device. Try Sync now.');
      }
    } finally {
      syncing = false;
    }
  }

  function labeledControl(label, input) {
    const wrapper = element('label', undefined, { class: 'gk-field' });
    wrapper.append(element('span', label), input);
    return wrapper;
  }

  function stepControls(step, item, answer, locked) {
    const row = element('li');
    const group = element('fieldset', undefined, { class: 'gk-item' });
    group.append(element('legend', step.text), element('p', step.summary, { class: 'gk-sub' }));
    row.append(group);
    if (!editable(step)) {
      group.append(element('p', 'Attach a photo online.'));
      return row;
    }
    if (step.kind === 'check' || step.kind === 'option') {
      const control = element('select', undefined, { name: step.kind === 'check' ? 'outcome-' + item : 'value-' + item });
      control.append(element('option', 'Not answered', { value: '' }));
      for (const choice of step.options ?? Object.keys(outcomeLabel)) {
        control.append(element('option', step.kind === 'check' ? outcomeLabel[choice] : choice, { value: choice }));
      }
      control.value = step.kind === 'check' ? answer.outcome : answer.value;
      control.disabled = locked;
      group.append(labeledControl('Answer', control));
    } else {
      const control = element('input', undefined, { name: 'value-' + item, maxlength: 1000 });
      if (step.kind === 'number') control.inputMode = 'decimal';
      control.value = answer.value;
      control.readOnly = locked;
      group.append(labeledControl(step.kind === 'number' ? 'Reading (' + step.unit + ')' : 'Answer', control));
    }
    const note = element('input', undefined, { name: 'note-' + item, maxlength: 1000 });
    note.value = answer.note;
    note.readOnly = locked;
    group.append(labeledControl('Note', note));
    return row;
  }

  function renderPack() {
    const { data } = pack;
    const baseline = data.steps.map((step, item) => initialAnswer(step, data.results.find(row => row.item === item)));
    const answers = pack.draft ? structuredClone(pack.draft) : baseline.map(answer => ({ ...answer }));
    const heading = workspace.querySelector('h1');
    heading.textContent = orderNumber(data) + ' · ' + data.title;
    const form = element('form', undefined, { class: 'gk-form' });
    const list = element('ol', undefined, { class: 'gk-checklist' });
    const locked = Boolean(pack.pending);
    const rows = data.steps.map((step, item) => stepControls(step, item, answers[item], locked));
    const showConditions = () => applicable(data.steps, answers).forEach((enabled, item) => {
      rows[item].hidden = !enabled;
    });
    showConditions();
    list.append(...rows);
    const actions = element('div', undefined, { class: 'gk-actions' });
    const save = action('Save results', { type: 'submit' });
    const retry = action('Sync now', { class: 'gk-secondary' });
    const remove = action('Remove from this device', { class: 'gk-secondary' });
    save.hidden = locked;
    retry.hidden = !locked || Boolean(pack.blocked);
    actions.append(save, retry, remove, element('a', 'View current job online', { href: '/app/work/' + data.id + '?online=1#checklist' }));
    form.append(element('h2', data.checklist + ', revision ' + data.revision),
      element('p', 'Applicable answers, checklist meter readings and notes sync. Attach photos and submit for review in the online work order.'),
      list, actions);
    content.replaceChildren(element('p', data.place), ...(data.description ? [element('p', data.description)] : []), form);
    report((connection === 'offline' ? 'Offline · ' : '') + message(pack));

    const changed = (answer, item) => answer.capturedAt !== undefined
      || ['outcome', 'value', 'note'].some(key => answer[key].trim() !== baseline[item][key]);
    form.addEventListener('input', event => {
      const field = event.target.name?.match(/^(outcome|value|note)-(\d+)$/);
      if (!field || !current() || locked) return;
      const item = Number(field[2]), key = field[1], answer = answers[item];
      answer[key] = event.target.value;
      if (key === 'value' && data.steps[item].meter) answer.capturedAt = answer.value.trim() ? Date.now() : undefined;
      showConditions();
      const draft = answers.some(changed) ? structuredClone(answers) : null;
      saving = saving.then(async () => {
        pack = await update(data.id, pack.stamp, { draft, blocked: null });
        if (current() && connection !== 'denied') report((connection === 'offline' ? 'Offline · ' : '') + message(pack));
      }).catch(() => {
        if (current()) report('Could not save this edit on the device. Try again or reopen the checklist.');
      });
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (save.disabled || locked || !current()) return;
      const applies = applicable(data.steps, answers);
      const items = data.steps.flatMap((step, item) => applies[item] && editable(step) && changed(answers[item], item) ? [item] : []);
      if (!items.length) return report('There are no changed answers to sync.');
      const body = { scope, submissionKey: crypto.randomUUID(), revision: data.revisionId, version: data.version };
      for (const item of items) {
        const answer = answers[item];
        if (!outcomeOf(data.steps[item], answer)) return report('Enter a valid answer for ' + data.steps[item].text + '.');
        for (const key of ['outcome', 'value', 'note']) body[key + '-' + item] = answer[key];
        if (answer.capturedAt !== undefined) body['capturedAt-' + item] = answer.capturedAt;
      }
      save.disabled = true;
      const fields = form.querySelectorAll('fieldset');
      fields.forEach(field => { field.disabled = true; });
      try {
        await saving;
        pack = await update(data.id, pack.stamp, { draft: structuredClone(answers), pending: { body, items }, blocked: null });
        renderPack();
        await reconnect();
      } catch {
        if (current()) report('Could not queue this checklist. Your draft may have changed in another tab.');
      } finally {
        save.disabled = false;
        fields.forEach(field => { field.disabled = false; });
      }
    });

    retry.addEventListener('click', reconnect);
    remove.addEventListener('click', async () => {
      if (syncing || !current()) return;
      if ((pack.draft || pack.pending) && !confirm('Remove this download and its unsynced answers from this device?')) return;
      try {
        await saving;
        await update(data.id, pack.stamp, null);
        location.assign(shell);
      } catch {
        if (current()) report('Could not remove the checklist. Reopen it and try again.');
      }
    });
  }

  async function showWorkspace() {
    if (selected) {
      pack = await read(packKey(selected));
      if (!current()) return;
      if (!pack) return report('This job is not downloaded on this device.');
      renderPack();
      await replay();
    } else {
      const jobs = await transaction('readonly', (store, done) => {
        const get = store.getAll(IDBKeyRange.bound([scope], [scope, []]));
        get.onsuccess = () => done(get.result);
      });
      if (!current()) return;
      const list = element('ul', undefined, { class: 'gk-card' });
      for (const job of jobs) {
        const item = element('li');
        item.append(element('a', orderNumber(job.data) + ' · ' + job.data.title, { href: offlineUrl(job.data.id) }),
          element('p', message(job), { class: 'gk-sub' }));
        list.append(item);
      }
      content.replaceChildren(...(jobs.length ? [list] : []));
      report(jobs.length ? (connection === 'offline' ? 'Offline · Downloaded checklists' : 'Downloaded checklists')
        : 'No offline jobs. Open an assigned job and download its checklist while connected.');
    }
  }

  async function reconnect() {
    try {
      if (!await connect()) return;
      if (pack) {
        // Restore the form when access returns after a temporarily expired session.
        if (!content.querySelector('form')) renderPack();
        else if (!syncing) report((connection === 'offline' ? 'Offline · ' : '') + message(pack));
        await replay();
      } else {
        await showWorkspace();
      }
    } catch {
      if (current()) report('Could not check sync. Saved drafts remain on this device.');
    }
  }

  window.addEventListener('online', () => { if (workspace) void reconnect(); });
  window.addEventListener('offline', () => {
    connection = 'offline';
    if (pack && current()) report('Offline · ' + message(pack));
  });
  for (const event of ['focus', 'pageshow']) {
    window.addEventListener(event, () => {
      if (current() && workspace && pack && navigator.onLine) void reconnect();
    });
  }

  void openStore().then(() => download ? prepareDownload() : reconnect()).catch(() => {
    if (current()) report('Could not open offline checklist storage in this browser.');
  });
})();
