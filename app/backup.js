import { backupText, collectionNotice, MAX_FILE, parseBackup, today, vaultCSV } from '../watch-search/collection-store.js';
import { openWishlist, readWishlistBackup, wishlistBackup } from './wishlist.mjs';

import { backupPortfolio, restorePortfolio, PREFS, readLocal } from './portfolio.mjs';
import { decryptBackup, encryptBackup, isEncryptedBackup } from './crypto.mjs';
import { RECOVERY_KEY, flush as flushEncrypted, status as vaultStatus, verifyPersisted } from './collection-store.js';

const byId = id => document.getElementById(id);
const maxBackupBytes = 96 * 1024 * 1024;

function download(content, name, type) {
  const blob = new Blob([content], { type });
  if (type === 'application/json' && blob.size > maxBackupBytes) {
    throw Error('This backup is larger than the 96 MB restore limit. Reduce the size of your collection photos in the full Vault before exporting.');
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

export function setupBackup({ db, latestPhotos, reload, reloadWishlist, refreshControls }) {
  const wishlist = openWishlist();
  const input = byId('backup-file');
  const feedback = byId('backup-feedback');
  const clear = byId('clear-backup-file');
  const controls = ['export-json', 'export-csv', 'export-wishlist', 'import-backup', 'clear-backup-file'].map(byId);
  const mode = byId('restore-mode');
  const recovery = byId('recovery');
  const recoveryKey = 'mrtictoctalk:app-before-replace:v1';
  try { recovery.hidden = !localStorage.getItem(recoveryKey); }
  catch { /* The collection store reports unavailable storage. */ }
  recovery.addEventListener('click', () => operation(() => {
    const raw = localStorage.getItem(recoveryKey);
    parseBackup(raw);
    download(raw, 'Vault-recovery.json', 'application/json');
    return 'Your recovery copy is ready.';
  }));
  controls.push(mode, recovery);
  let busy = false;

  async function operation(task) {
    if (busy) return;
    busy = true;
    input.disabled = true;
    controls.forEach(control => { control.disabled = true; });
    feedback.textContent = 'Working on your backup…';
    try { feedback.textContent = await task(); }
    catch (error) { feedback.textContent = error.message; }
    finally {
      busy = false;
      input.disabled = false;
      controls.forEach(control => { control.disabled = false; });
      refreshControls();
      if (document.activeElement === document.body && !feedback.closest('[hidden]')) feedback.focus();
    }
  }

  async function exportCollection(format) {
    const current = db.load();
    if (current.error) throw Error(current.error);
    const json = format === 'json';
    let content;
    if (json) {
      const { withPhotos } = await import('../assets/js/vault-photos.js');
      const { withExtras, openExtras } = await import('../assets/js/vault-wear-log.js');
      const records = backupText(current, today());
      if (new Blob([records]).size > MAX_FILE) throw Error('The collection is larger than the 16 MB restore limit.');
      const data = JSON.stringify({ ...JSON.parse(records), ...backupPortfolio(current.watches) });
      content = withPhotos(withExtras(data, openExtras().load()), await (await latestPhotos()).exportAll());
    } else content = vaultCSV(current);
    download(content, 'MrTicTocTalk-Vault.' + format, json ? 'application/json' : 'text/csv;charset=utf-8');
    if (!json) return 'Your export is ready to download.';
    try { await db.markBackedUp(current.revision); }
    catch { return 'Your export is ready to download. The backup reminder could not be updated.'; }
    finally { reload(); }
    return 'Your export is ready to download.';
  }

  async function restoreRecords(incoming, action, current) {
    // Recovery from corrupt storage already retains the raw records in the shared store.
    if (action !== 'replace' || current.error || !(current.watches.length || current.conflicts.length)) {
      return db.restore(incoming, action, current.revision);
    }
    const copy = JSON.stringify({ ...JSON.parse(backupText(current)), ...backupPortfolio(current.watches) });
    parseBackup(copy);
    if (db.load().revision !== current.revision) throw Error('Collection changed. Review it and try again.');
    const previous = localStorage.getItem(recoveryKey);
    try { localStorage.setItem(recoveryKey, copy); }
    catch { throw Error('Cannot save a recovery copy. Your collection is unchanged.'); }
    recovery.hidden = false;
    try {
      return await db.restore(incoming, action, current.revision);
    } catch (error) {
      // A failed write must not discard a previous recovery point or a newer tab's copy.
      if (localStorage.getItem(recoveryKey) === copy && db.load().revision === current.revision) {
        if (previous === null) localStorage.removeItem(recoveryKey);
        else localStorage.setItem(recoveryKey, previous);
        recovery.hidden = previous === null;
      }
      throw error;
    }
  }

  async function importCollection(raw) {
    const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
    const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
    const apart = splitPhotos(raw);
    const { main, extras, portfolio } = splitBackup(apart.rest);
    const incoming = parseBackup(main);
    const current = db.load();
    const recovering = Boolean(current.error);
    const action = recovering ? 'replace' : mode.value;
    const count = incoming.watches.length;
    const question = recovering
      ? 'Recover your unreadable collection with ' + count + ' watches? Original records will be retained.'
      : action === 'replace'
        ? 'Replace ' + current.watches.length + ' saved watches with ' + count +
          '? This overwrites the previous recovery copy with your current watch records. Existing photos are kept.'
        : 'Merge ' + count + ' watches into your collection? Saved details take priority. Conflicts stay in your backup.';
    if (!window.confirm(question)) return null;

    // Prepare photos before writing any watch records. A retry merges over any
    // records already restored if a browser storage write fails later.
    const photoStore = apart.photos ? await latestPhotos() : null;
    const allowed = new Set([...current.watches, ...incoming.watches].map(watch => watch.id));
    let skipped = apart.skipped;
    const prepared = [];
    for (const [id, data] of Object.entries(apart.photos ?? {})) {
      if (!allowed.has(id)) { skipped++; continue; }
      if (photoStore.has(id)) continue;
      const full = jpegFromDataUrl(data);
      try { prepared.push([id, { full, ...await thumbFromBlob(full) }]); }
      catch { skipped++; }
    }

    const restored = await restoreRecords(incoming, action, current);
    try {
      for (const [id, photo] of prepared) await photoStore.set(id, photo);
      if (extras) {
        const store = openExtras();
        store.save(mergeExtras(store.load(), extras));
      }
      if (portfolio) restorePortfolio(portfolio, restored.watches);
    } catch {
      throw Error('Watches were restored, but some photos, Wrist Check data or portfolio data could not be saved. Free up browser space and try this backup again.');
    } finally {
      reload();
      if (photoStore) await latestPhotos().catch(() => {});
    }
    const note = collectionNotice({ ...restored, conflicts: [] });
    return ['Backup imported.', skipped ? skipped + (skipped === 1 ? ' photo was skipped.' : ' photos were skipped.') : '', note]
      .filter(Boolean).join(' ');
  }

  byId('export-json').addEventListener('click', () => operation(() => exportCollection('json')));
  byId('export-csv').addEventListener('click', () => operation(() => exportCollection('csv')));
  byId('export-wishlist').addEventListener('click', () => operation(() => {
    download(wishlistBackup(wishlist.load()), 'MrTicTocTalk-Wishlist.json', 'application/json');
    return 'Your Wishlist backup is ready to download.';
  }));

  const showClear = () => { clear.hidden = !input.files.length; };
  showClear();
  input.addEventListener('change', showClear);
  clear.addEventListener('click', () => {
    input.value = '';
    clear.hidden = true;
    input.focus();
  });
  byId('backup-import').addEventListener('submit', event => {
    event.preventDefault();
    operation(async () => {
      const file = input.files[0];
      if (!file) throw Error('Choose a JSON backup first.');
      if (file.size > maxBackupBytes) throw Error('Choose a JSON backup of 96 MB or less.');
      const raw = await file.text();
      const wanted = readWishlistBackup(raw);
      let note;
      if (wanted) {
        if (!window.confirm('Merge ' + wanted.length + ' Wishlist entries? Saved matches will be kept.')) {
          return 'Restore cancelled.';
        }
        await wishlist.merge(wanted);
        reloadWishlist();
        note = 'Wishlist backup imported. For matching IDs, the saved Wishlist entry was kept.';
      } else note = await importCollection(raw);
      if (note) { mode.value = 'merge'; input.value = ''; clear.hidden = true; }
      return note ?? 'Restore cancelled.';
    });
  });

  return { editing: () => busy || input.files.length > 0, busy: () => busy };
}


// ---------- Full Vault bundle (one file for moving to vault.mrtictoctalk.com) ----------
export const BUNDLE_FORMAT = 'mrtictoctalk-vault-bundle-v1';
const WISHLIST_KEY = 'mrtictoctalk:app-wishlist:v1';
const DISMISSED_KEY = 'mrtictoctalk:app-dismissed-ownership:v1';

const jsonOr = (raw, fallback) => { try { return raw == null ? fallback : JSON.parse(raw); } catch { return fallback; } };

export async function buildBundle({ db, latestPhotos }) {
  const current = db.load();
  if (current.error) throw Error(current.error);
  const { withPhotos } = await import('../assets/js/vault-photos.js');
  const { withExtras, openExtras } = await import('../assets/js/vault-wear-log.js');
  const records = backupText(current, today());
  const data = JSON.stringify({ ...JSON.parse(records), ...backupPortfolio(current.watches) });
  const collection = JSON.parse(withPhotos(withExtras(data, openExtras().load()), await (await latestPhotos()).exportAll()));
  const wishlist = jsonOr(localStorage.getItem(WISHLIST_KEY), []);
  const bundle = {
    format: BUNDLE_FORMAT, version: 1, exported_on: new Date().toISOString(),
    collection,
    wishlist: Array.isArray(wishlist) ? wishlist : [],
    prefs: readLocal(PREFS, {}),
    recovery_copy: localStorage.getItem(RECOVERY_KEY),
    dismissed_ownership: localStorage.getItem(DISMISSED_KEY)
  };
  bundle.counts = countBundle(bundle);
  return bundle;
}

// Counts used by the side-by-side migration verification report.
export function countBundle(bundle) {
  const c = bundle.collection ?? {};
  const watches = Array.isArray(c.watches) ? c.watches : [];
  const extras = c.vault_extras ?? {};
  const wear = extras.wear ?? {};
  const binders = c.binders ?? {};
  const valued = watches.filter(w => w.purchase != null || w.estimate != null);
  return {
    watch_records: watches.length,
    owner_photos: Object.keys(c.vault_photos?.photos ?? {}).length,
    wishlist: Array.isArray(bundle.wishlist) ? bundle.wishlist.length : 0,
    wrist_check_days: Object.keys(wear).length,
    wrist_check_entries: Object.values(wear).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0),
    serial_numbers: Object.keys(extras.serials ?? {}).length,
    binders: Array.isArray(binders.binders) ? binders.binders.length : 0,
    binder_assignments: Object.keys(binders.assign ?? {}).length,
    valuations: valued.length,
    valuation_total_cents: valued.reduce((sum, w) => sum + (w.estimate ?? 0), 0),
    purchase_total_cents: valued.reduce((sum, w) => sum + (w.purchase ?? 0), 0),
    service_records: watches.reduce((sum, w) => sum + (Array.isArray(w.vault?.services) ? w.vault.services.length : 0), 0),
    value_history_points: Array.isArray(c.value_history) ? c.value_history.length : 0,
    conflicts: Array.isArray(c.conflicts) ? c.conflicts.length : 0,
    held_records: Array.isArray(c.held) ? c.held.length : 0,
    preferences: Object.keys(bundle.prefs ?? {}).length,
    recovery_copy: bundle.recovery_copy ? 1 : 0
  };
}

export const COUNT_LABELS = {
  watch_records: 'Watch records', owner_photos: 'Owner photos', wishlist: 'Wishlist entries',
  wrist_check_days: 'Wrist Check days', wrist_check_entries: 'Wrist Check entries', serial_numbers: 'Serial numbers',
  binders: 'Binders', binder_assignments: 'Binder assignments', valuations: 'Watches with a valuation or purchase price',
  valuation_total_cents: 'Valuation total (cents)', purchase_total_cents: 'Purchase total (cents)',
  service_records: 'Service records', value_history_points: 'Value history points', conflicts: 'Conflicting records',
  held_records: 'Held unreadable records', preferences: 'Preferences', recovery_copy: 'Recovery copy'
};

export function compareCounts(original, restored) {
  const rows = Object.keys(COUNT_LABELS).map(key => {
    const a = Number(original?.[key] ?? 0), b = Number(restored?.[key] ?? 0);
    return { key, label: COUNT_LABELS[key], original: a, restored: b, status: a === b ? 'PASS' : 'MISMATCH' };
  });
  return { rows, status: rows.every(row => row.status === 'PASS') ? 'PASS' : 'MISMATCH' };
}

export function readBundle(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { throw Error('This file is not a Full Vault bundle.'); }
  if (!data || data.format !== BUNDLE_FORMAT) return null;
  if (data.version !== 1 || !data.collection || typeof data.collection !== 'object') throw Error('This Full Vault bundle could not be read. Nothing was changed.');
  return data;
}

export async function countStored({ db, latestPhotos }) {
  return (await buildBundle({ db, latestPhotos })).counts;
}

// Restores a bundle by merging into this device. Saved details win on conflicts, matching the normal import.
export async function importBundle(bundle, { db, latestPhotos, reloadWishlist }) {
  const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
  const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
  const apart = splitPhotos(JSON.stringify(bundle.collection));
  const { main, extras, portfolio } = splitBackup(apart.rest);
  const incoming = parseBackup(main);
  const current = db.load();
  const restored = await db.restore(incoming, current.error ? 'replace' : 'merge', current.revision);
  const ids = new Set(db.load().watches.map(w => w.id));
  if (apart.photos) {
    const photoStore = await latestPhotos();
    // Keep every owner photo in the bundle, including photos whose watch record is held or missing.
    for (const [id, data] of Object.entries(apart.photos)) {
      const full = jpegFromDataUrl(data);
      if (!full) continue;
      await photoStore.set(id, { full, ...await thumbFromBlob(full) });
    }
  }
  if (extras) { const store = openExtras(); store.save(mergeExtras(store.load(), extras)); }
  if (portfolio) restorePortfolio(portfolio, restored.watches);
  if (Array.isArray(bundle.wishlist) && bundle.wishlist.length) {
    await openWishlist().merge(bundle.wishlist);
    reloadWishlist?.();
  }
  if (bundle.prefs && typeof bundle.prefs === 'object' && !Array.isArray(bundle.prefs)) {
    localStorage.setItem(PREFS, JSON.stringify({ ...bundle.prefs, ...readLocal(PREFS, {}) }));
  }
  if (typeof bundle.recovery_copy === 'string' && localStorage.getItem(RECOVERY_KEY) === null) {
    localStorage.setItem(RECOVERY_KEY, bundle.recovery_copy);
  }
  if (typeof bundle.dismissed_ownership === 'string' && localStorage.getItem(DISMISSED_KEY) === null) {
    localStorage.setItem(DISMISSED_KEY, bundle.dismissed_ownership);
  }
  // Confirm the import is really saved before any migration report can say PASS.
  try {
    await flushEncrypted();
    if (vaultStatus().enabled) await verifyPersisted();
    else {
      // Without passphrase protection, read the stored records back from this device.
      for (const key of [WISHLIST_KEY, PREFS]) {
        const value = localStorage.getItem(key);
        if (value !== null && key === WISHLIST_KEY) JSON.parse(value);
      }
      const check = db.load();
      if (check.error) throw Error(check.error);
    }
  } catch (error) {
    const failure = Error('The imported data could not be saved and read back on this device: ' + (error?.message ?? error) +
      ' The migration did NOT pass. Keep your original data and do not erase it.');
    failure.migrationFailed = true;
    throw failure;
  }
  return countStored({ db, latestPhotos });
}

// Builds the side-by-side report. A failed save always produces FAILED, never PASS.
export async function migrationReport(original, restore) {
  let restored;
  try { restored = await restore(); }
  catch (error) {
    return { status: 'FAILED', rows: [], error: error?.message ?? String(error) };
  }
  return compareCounts(original, restored);
}

const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};

export function renderReport(host, report, heading = 'Migration verification report') {
  host.replaceChildren();
  host.hidden = false;
  const verdict = make('p', report.status === 'PASS'
    ? 'PASS: every count matches the original bundle. Only erase the old copy after you have checked this report.'
    : report.status === 'FAILED'
      ? 'FAILED: ' + (report.error ?? 'the imported data could not be saved.') + ' Do not erase the original data.'
      : 'MISMATCH: some counts differ. Do not erase the original data. Import the bundle again or check the file.',
  'migration-verdict ' + String(report.status).toLowerCase());
  verdict.setAttribute('role', 'status');
  const table = make('table', undefined, 'migration-report');
  const head = make('tr');
  for (const label of ['Item', 'Original bundle', 'Restored here', 'Status']) {
    const th = make('th', label); th.scope = 'col'; head.append(th);
  }
  const thead = make('thead'); thead.append(head); table.append(thead);
  const body = make('tbody');
  for (const row of report.rows ?? []) {
    const tr = make('tr');
    const th = make('th', row.label); th.scope = 'row';
    tr.append(th, make('td', String(row.original)), make('td', String(row.restored)), make('td', row.status));
    body.append(tr);
  }
  table.append(body);
  host.append(make('h3', heading), verdict, table);
}

// Masked passphrase dialog built with DOM APIs only. Never uses the plain text prompt dialog, and no inline scripts or styles.
export function askPassphrase(message, confirmIt = false) {
  return new Promise(resolve => {
    const dialog = make('dialog', undefined, 'vault-passphrase-dialog');
    dialog.setAttribute('aria-labelledby', 'vault-passphrase-title');
    const form = make('form');
    form.noValidate = true;
    const title = make('h3', 'Passphrase'); title.id = 'vault-passphrase-title';
    const field = (id, text, autocomplete) => {
      const label = make('label', text); label.htmlFor = id;
      const input = make('input'); input.type = 'password'; input.id = id; input.autocomplete = autocomplete;
      input.required = true;
      return [label, input];
    };
    const [label, input] = field('vault-backup-passphrase', message, confirmIt ? 'new-password' : 'current-password');
    const confirmField = confirmIt ? field('vault-backup-passphrase-confirm', 'Type the same passphrase again', 'new-password') : null;
    const error = make('p', '', 'vault-passphrase-error'); error.setAttribute('role', 'alert');
    const buttons = make('div', undefined, 'actions');
    const ok = make('button', confirmIt ? 'Encrypt and download' : 'Open backup', 'primary'); ok.type = 'submit';
    const cancel = make('button', 'Cancel', 'secondary'); cancel.type = 'button';
    buttons.append(ok, cancel);
    form.append(title, label, input, ...(confirmField ?? []), error, buttons);
    dialog.append(form);
    let result = null;
    const finish = value => { result = value; input.value = ''; if (confirmField) confirmField[1].value = ''; dialog.close(); };
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!input.value) { error.textContent = 'Enter a passphrase.'; input.focus(); return; }
      if (confirmField && confirmField[1].value !== input.value) { error.textContent = 'The passphrases did not match. Nothing was changed.'; confirmField[1].select(); return; }
      finish(input.value);
    });
    cancel.addEventListener('click', () => finish(null));
    dialog.addEventListener('cancel', () => { result = null; });
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); });
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
    input.focus();
  });
}

export function setupBundleTools({ db, latestPhotos, reload, reloadWishlist }) {
  const anchor = byId('backup-feedback');
  if (!anchor || byId('bundle-tools')) return;
  const section = make('div', undefined, 'bundle-tools');
  section.id = 'bundle-tools';
  section.append(make('h3', 'Move or back up everything in one file'),
    make('p', 'The Full Vault bundle holds your watches, serial numbers, service records, valuations, value history, owner photos, Wrist Check, binders, Wishlist, preferences and recovery copy in one file. Use it to move to vault.mrtictoctalk.com.'));
  const feedback = make('p', '', 'bundle-feedback'); feedback.setAttribute('role', 'status');
  const report = make('div'); report.id = 'migration-report'; report.hidden = true;
  const exportBundle = make('button', 'Export Full Vault Bundle', 'primary'); exportBundle.type = 'button';
  const exportEncrypted = make('button', 'Export Encrypted Backup', 'secondary'); exportEncrypted.type = 'button';
  const file = make('input'); file.type = 'file'; file.accept = '.json,application/json'; file.id = 'bundle-file';
  const fileLabel = make('label', 'Import Full Vault Bundle or encrypted backup'); fileLabel.htmlFor = 'bundle-file';
  const importButton = make('button', 'Import Full Vault Bundle', 'secondary'); importButton.type = 'button';
  const actions = make('div', undefined, 'actions'); actions.append(exportBundle, exportEncrypted);
  section.append(actions, fileLabel, file, importButton, feedback, report);
  anchor.after(section);

  const guard = async task => {
    if (vaultStatus().locked) { feedback.textContent = 'Unlock your Vault first.'; return; }
    [exportBundle, exportEncrypted, importButton].forEach(b => { b.disabled = true; });
    try { feedback.textContent = await task() ?? ''; }
    catch (error) { feedback.textContent = error.message; }
    finally { [exportBundle, exportEncrypted, importButton].forEach(b => { b.disabled = false; }); }
  };

  exportBundle.addEventListener('click', () => guard(async () => {
    const bundle = await buildBundle({ db, latestPhotos });
    download(JSON.stringify(bundle, null, 2) + '\n', 'MrTicTocTalk-Full-Vault-Bundle.json', 'application/json');
    return 'Your Full Vault bundle is ready to download. Keep it private.';
  }));

  exportEncrypted.addEventListener('click', () => guard(async () => {
    const passphrase = await askPassphrase('Choose a passphrase for this encrypted backup (at least 8 characters). If you lose it, the backup cannot be opened.', true);
    if (passphrase === null) return 'Encrypted export cancelled.';
    const bundle = await buildBundle({ db, latestPhotos });
    download(await encryptBackup(JSON.stringify(bundle), passphrase), 'MrTicTocTalk-Full-Vault-Encrypted.json', 'application/json');
    return 'Your encrypted backup is ready. It cannot be opened without the passphrase, and a lost passphrase cannot be recovered.';
  }));

  importButton.addEventListener('click', () => guard(async () => {
    const chosen = file.files[0];
    if (!chosen) throw Error('Choose a Full Vault bundle or encrypted backup first.');
    if (chosen.size > maxBackupBytes) throw Error('Choose a file of 96 MB or less.');
    let raw = await chosen.text();
    if (isEncryptedBackup(raw)) {
      const passphrase = await askPassphrase('Enter the passphrase for this encrypted backup');
      if (passphrase === null) return 'Import cancelled.';
      raw = await decryptBackup(raw, passphrase);
    }
    const bundle = readBundle(raw);
    if (!bundle) throw Error('Choose a Full Vault bundle. Use Import backup above for older backup files.');
    if (!window.confirm('Import this Full Vault bundle? Saved details are kept when records match.')) return 'Import cancelled.';
    const original = bundle.counts ?? countBundle(bundle);
    const result = await migrationReport(original, () => importBundle(bundle, { db, latestPhotos, reloadWishlist }));
    reload?.();
    renderReport(report, result);
    if (result.status === 'FAILED') return result.error;
    file.value = '';
    return result.status === 'PASS'
      ? 'Bundle imported. All counts match.'
      : 'Bundle imported, but some counts do not match. Keep your original data and review the report.';
  }));
}
