import { backupText, collectionNotice, MAX_FILE, parseBackup, today, vaultCSV } from '../watch-search/collection-store.js';
import { openWishlist, readWishlistBackup, wishlistBackup } from './wishlist.mjs';

import { backupPortfolio, restorePortfolio } from './portfolio.mjs';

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
