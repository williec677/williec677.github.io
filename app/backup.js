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

  async function importCollection(raw) {
    const { jpegFromDataUrl, splitPhotos, thumbFromBlob } = await import('../assets/js/vault-photos.js');
    const { mergeExtras, openExtras, splitBackup } = await import('../assets/js/vault-wear-log.js');
    const apart = splitPhotos(raw);
    const { main, extras, portfolio } = splitBackup(apart.rest);
    const incoming = parseBackup(main);
    const current = db.load();
    const recovering = Boolean(current.error);
    if (recovering && !window.confirm('Restore this backup to recover your unreadable collection? The original records will be kept for recovery.')) {
      return null;
    }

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

    const restored = await db.restore(incoming, recovering ? 'replace' : 'merge', current.revision);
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

  input.addEventListener('change', () => { clear.hidden = !input.files.length; });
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
        await wishlist.merge(wanted);
        reloadWishlist();
        note = 'Wishlist backup imported. For matching IDs, the saved Wishlist entry was kept.';
      } else note = await importCollection(raw);
      if (note) { input.value = ''; clear.hidden = true; }
      return note ?? 'Restore cancelled.';
    });
  });

  return { editing: () => busy || input.files.length > 0, busy: () => busy };
}
