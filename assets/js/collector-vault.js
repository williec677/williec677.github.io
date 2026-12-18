import { loadIndex } from '../../watch-search/catalogue.js';
import { easyAdd } from './vault-easy-add.js';
import { vaultExtras } from './vault-extras.js';
import { splitBackup } from './vault-wear-log.js';
import { LARGE_BACKUP_BYTES, megabytes, openPhotoStore, preparePhoto, splitPhotos, thumbFromBlob, withPhotos } from './vault-photos.js';
import { clearPhotoAfterIdentityEdit } from '../../watch-search/photos.js';
import { itemOf } from '../../watch-search/collection-actions.js';
import { backupText, collectionNotice, dollarsToCents, moneyInput, openCollection, ownsKey, parseBackup, today, toVault, vaultCSV, vaultEdit } from '../../watch-search/collection-store.js';

(() => {
  'use strict';
  const vault = document.querySelector('#vault');
  const byId = id => document.getElementById(id);
  const form = byId('watch-entry');
  const service = byId('service-entry');
  const catalog = JSON.parse(byId('vault-catalog').textContent);
  const db = openCollection();
  const track = (name, values) => window.collectorEvent?.(name, values);
  const status = message => {
    const notice = byId('vault-status');
    notice.classList.remove('vault-toast');
    notice.textContent = message;
  };
  const textFields = ['brand','model','reference','purchaseDate','estimateDate','condition','boxPapers','warrantyDate','lastService','nextService','notes'];
  const moneyFields = ['purchase','valuation'];
  const controls = byId('watch-controls');
  const importButton = byId('import-apply');
  const importFile = byId('import-file');
  const originalLimits = new Map([...form.querySelectorAll('[maxlength]')].map(field => [field, field.maxLength]));
  let snapshot, editing, editRevision, editValues, serviceRevision, busy = false, importing = false;
  let knownBrands = [];
  let brandsRequest;
  function loadBrands() {
    brandsRequest ??= loadIndex().then(index => {
      knownBrands = index.brands.map(entry => entry.name).sort();
      byId('vault-brands').replaceChildren(...knownBrands.map(name => new Option(name, name)));
    }).catch(() => { brandsRequest = undefined; });
    return brandsRequest;
  }
  const canonicalBrand = value => knownBrands.find(name => name.toLowerCase() === value.trim().toLowerCase()) ?? value;
  const brandField = form.elements.brand;
  brandField.addEventListener('focus', loadBrands);
  brandField.addEventListener('blur', () => {
    if (!editing || brandField.value !== editValues?.brand) brandField.value = canonicalBrand(brandField.value);
  });
  const panel = byId('vault-easy-panel');
  function openManual() {
    reset();
    panel.replaceChildren();
    if (!snapshot || snapshot.error) return;
    form.hidden = false;
    byId('vault-manual').setAttribute('aria-expanded', 'true');
    brandField.focus();
  }
  async function saveEasy(item, title) {
    if (busy || !snapshot || snapshot.error) throw Error('The collection is unavailable. Try again.');
    busy = true;
    try {
      snapshot = project(await db.add(item, snapshot.revision));
      render();
      status('Added: ' + title);
      const toast = byId('vault-status');
      toast.classList.add('vault-toast');
      setTimeout(() => { if (toast.textContent === 'Added: ' + title) toast.classList.remove('vault-toast'); }, 4500);
      search.input.value = '';
      search.input.focus({ preventScroll: true });
    } catch (error) {
      reload();
      throw error;
    } finally { busy = false; }
  }
  const search = easyAdd(document.querySelector('[data-watch-search="vault"]'), panel, saveEasy, openManual);
  byId('vault-manual').addEventListener('click', openManual);
  document.querySelector('.vault-float').addEventListener('click', () => {
    reset();
    search.input.focus({ preventScroll: true });
  });
  const label = watch => [watch.brand, watch.model].filter(Boolean).join(' ');
  const extras = vaultExtras({ status });
  // Owner photos live in IndexedDB on this device. The register, Wrist Check, cards and PDF read them through this object.
  const photos = openPhotoStore();
  window.VaultOwnerPhotos = photos;
  const photoInput = byId('owner-photo-input');
  let photoTarget = null;
  function photoNote() {
    const note = byId('photo-note');
    if (!note) return;
    const count = photos.count();
    const size = photos.backupBytes();
    note.textContent = count ? 'Owner photos on this device: ' + count + '. They add about ' + megabytes(size) + ' to a backup.' : 'Add a photo of your own watch from My Watches. It stays on this device and goes into your JSON backup.';
    const warn = byId('photo-warning');
    warn.hidden = size < LARGE_BACKUP_BYTES;
  }
  photos.subscribe(() => { photoNote(); if (snapshot && !snapshot.error) render(); });
  photos.init().then(photoNote).catch(() => photoNote());
  photoInput.addEventListener('change', async () => {
    const file = photoInput.files[0];
    const target = photoTarget;
    photoInput.value = '';
    if (!file || !target) return;
    status('Saving your photo.');
    try {
      await photos.set(target, await preparePhoto(file));
      navigator.storage?.persist?.().catch(() => {});
      status('Photo saved on this device. It is never uploaded.');
    } catch (error) { fail(error); }
  });

  const project = state => ({ ...state, shared: state.watches, watches: state.watches.map(item => ({ ...toVault(item), catalogue_id: item.catalogue_id, added_on: item.added_on })) });

  function render() {
    VaultRegister.render(snapshot.watches, catalog, vault.dataset.base);
    byId('vault-add-title').textContent = snapshot.watches.length ? 'Add a watch' : 'Add your first watch';
    CollectorCharts.vault(byId('vault-charts'), snapshot.watches);
    extras.update(snapshot.error ? [] : snapshot.watches);
    const select = service.elements.watchId;
    const previous = select.value;
    select.replaceChildren(...snapshot.watches.map(w => new Option(label(w), w.id)));
    if (serviceRevision && previous && !snapshot.watches.some(w => w.id === previous)) {
      select.prepend(new Option('Watch no longer in the collection', previous));
    }
    if ([...select.options].some(option => option.value === previous)) select.value = previous;
    service.hidden = !select.length;
    if (snapshot.error) form.hidden = true;
    byId('export-json').disabled = byId('export-csv').disabled = byId('clear-vault').disabled = !!snapshot.error;
    importButton.disabled = importing;
    byId('backup-controls').hidden = false;
  }

  function reload() {
    try {
      snapshot = project(db.load());
      render();
      status(collectionNotice(snapshot));
    } catch (error) {
      status(error.message);
      if (!snapshot) form.hidden = service.hidden = byId('backup-controls').hidden = true;
    }
  }
  function reset() {
    editing = null;
    form.hidden = true;
    byId('vault-manual').setAttribute('aria-expanded', 'false');
    editRevision = editValues = null;
    form.reset();
    for (const [field, limit] of originalLimits) field.maxLength = limit;
    form.elements.brand.required = form.elements.model.required = true;
    byId('entry-title').textContent = 'Add a watch';
  }
  function fail(error) {
    status(error.message || 'This action could not be completed.');
    byId('vault-status').focus();
  }
  // Preserve form edits and the revision at which an edit started until the write succeeds.
  async function commit(change, message, event, params, complete) {
    if (busy) return;
    busy = true;
    try {
      snapshot = project(await change());
      complete?.();
      render();
      status([message, collectionNotice(snapshot)].filter(Boolean).join(' '));
      if (event) track(event, params);
      return true;
    } catch (error) {
      reload();
      fail(error);
    } finally { busy = false; }
  }
  function saveWatch(watch, revision) {
    const original = snapshot.shared.find(item => item.id === watch.id);
    const { catalogue_id, added_on, ...formValues } = watch;
    const edited = vaultEdit(formValues, original);
    clearPhotoAfterIdentityEdit(edited, original);
    return watch.id ? db.update(edited, revision) : db.add(edited, revision);
  }
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const brand = brandField.value;
    const originalEdit = editing;
    await loadBrands();
    if (brandField.value !== brand || editing !== originalEdit) return;
    if (!editing || brand !== editValues?.brand) brandField.value = canonicalBrand(brand);
    const watch = {...editing};
    for (const key of textFields) {
      const value = form.elements[key].value;
      if (value !== editValues?.[key]) watch[key] = value;
    }
    try {
      for (const key of moneyFields) watch[key] = dollarsToCents(form.elements[key].value);
    } catch (error) { fail(error); return; }
    const revision = editing ? editRevision : snapshot.revision;
    commit(() => saveWatch(watch, revision), 'Watch saved in this browser.', editing ? 'vault_watch_edit' : 'vault_watch_add',
      {feature_location: 'watch_form'}, reset);
  });
  byId('cancel-edit').addEventListener('click', () => { reset(); byId('vault-manual').focus(); });
  vault.addEventListener('click', event => {
    const action = event.target.closest('[data-action]');
    if (!action || !snapshot) return;
    const watch = snapshot.watches.find(w => w.id === action.closest('[data-id]')?.dataset.id);
    if (!watch) return;
    switch (action.dataset.action) {
      case 'match-yes': {
        const suggestion = action.closest('[data-id]').suggestedWatch;
        const original = snapshot.shared.find(item => item.id === watch.id);
        if (!suggestion || !original) break;
        const added = itemOf(suggestion.record, suggestion.photos);
        const entered = Object.entries(original.specs || {}).filter(([, value]) => value);
        commit(() => db.update({
          ...original, brand: added.brand, model: added.model, catalogue_id: added.catalogue_id,
          photo_id: added.photo_id, matched_by: 'you',
          reference: original.reference || added.reference, collection: original.collection || added.collection,
          specs: { ...added.specs, ...Object.fromEntries(entered) }
        }, snapshot.revision), 'Watch match confirmed.');
        break;
      }
      case 'match-no': {
        const original = snapshot.shared.find(item => item.id === watch.id);
        commit(() => db.update({ ...original, matched_by: 'none' }, snapshot.revision), 'Watch photo dismissed.');
        break;
      }
      case 'edit':
        form.hidden = false;
        editing = watch;
        editRevision = snapshot.revision;
        form.elements.brand.required = form.elements.model.required = false;
        const box = form.elements.boxPapers;
        if (![...box.options].some(option => option.value === watch.boxPapers)) box.add(new Option(watch.boxPapers));
        editValues = {};
        for (const key of textFields) {
          form.elements[key].value = watch[key] || '';
          editValues[key] = form.elements[key].value;
        }
        for (const [field, limit] of originalLimits) field.maxLength = Math.max(limit, field.value.length);
        for (const key of moneyFields) form.elements[key].value = moneyInput(watch[key]);
        byId('entry-title').textContent = 'Edit watch';
        form.elements.brand.focus();
        break;
      case 'photo-add':
        photoTarget = watch.id;
        photoInput.click();
        break;
      case 'photo-delete':
        if (confirm('Delete your photo of this watch from this device?')) {
          photos.remove(watch.id).then(() => status('Photo deleted.')).catch(fail);
        }
        break;
      case 'delete':
        if (confirm('Delete this watch and its service records from this browser?')) {
          commit(() => db.remove(watch.id, snapshot.revision), 'Watch removed.', 'vault_watch_delete',
            {feature_location:'watch_register'}, () => { if (editing?.id === watch.id) reset(); photos.remove(watch.id).catch(() => {}); });
        }
        break;
      case 'research':
        track('vault_market_research_click', {placement:'watch_details'});
        break;
      case 'calculator':
        try {
          const expenses = watch.services.reduce((n,s) => n + s.cost, watch.legacyExpenses || 0);
          sessionStorage.setItem('mtt:calculator:' + new URL(action.href).pathname,
            JSON.stringify({purchase: watch.purchase, once: expenses}));
        } catch { /* The fixed calculator URL also works without session storage. */ }
        track('ownership_calculator_click', {source_page:'collector_vault',placement:'watch_details'});
        break;
    }
  });
  document.querySelector('[href="#manage"]').addEventListener('click', () => { reset(); });
  service.addEventListener('input', () => { serviceRevision ??= snapshot.revision; });
  service.elements.watchId.addEventListener('change', () => { serviceRevision = snapshot.revision; });
  service.addEventListener('submit', event => {
    event.preventDefault();
    const fields = service.elements;
    const watch = snapshot.watches.find(w => w.id === fields.watchId.value);
    if (!watch) { status('This watch was removed in another tab. Choose a watch before saving this service.'); return; }
    let cost;
    try { cost = dollarsToCents(fields.cost.value); } catch (error) { fail(error); return; }
    const entry = {date:fields.date.value, cost, description:fields.description.value.trim(), nextDate:fields.nextDate.value};
    const changed = {...watch, services:[...watch.services, entry]};
    if (!changed.lastService || entry.date >= changed.lastService) {
      changed.lastService = entry.date;
      if (entry.nextDate) changed.nextService = entry.nextDate;
    }
    commit(() => saveWatch(changed, serviceRevision ?? snapshot.revision), 'Service recorded.', 'vault_service_add',
      {feature_location:'service_form'}, () => { service.reset(); serviceRevision = null; });
  });
  controls.addEventListener('input', () => VaultRegister.filter(snapshot.watches, catalog, vault.dataset.base));
  byId('reset-filters').addEventListener('click', () => {
    controls.querySelectorAll('input').forEach(el => { el.value = ''; });
    controls.querySelectorAll('select').forEach(el => { el.selectedIndex = 0; });
    VaultRegister.filter(snapshot.watches, catalog, vault.dataset.base);
  });
  async function download(format) {
    try {
      const state = db.load();
      if (state.error) throw Error(state.error);
      let content = format === 'json' ? extras.backupText(backupText(state, today())) : vaultCSV(state);
      if (format === 'json') content = withPhotos(content, await photos.exportAll());
      const data = new Blob([content], {type:format === 'json' ? 'application/json' : 'text/csv;charset=utf-8'});
      const url = URL.createObjectURL(data);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'MrTicTocTalk-Vault.' + format;
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      let message = 'Your export is ready to download.';
      if (format === 'json' && content.length > LARGE_BACKUP_BYTES) message += ' This backup is large (about ' + megabytes(content.length) + ') because it holds photos. Keep it somewhere with room.';
      if (format === 'json') {
        try { snapshot = project(await db.markBackedUp(state.revision)); }
        catch { message += ' The reminder could not be updated.'; }
      }
      status([message, collectionNotice(snapshot)].filter(Boolean).join(' '));
      track('vault_export', {export_format:format});
    } catch (error) { fail(error); }
  }
  byId('export-json').addEventListener('click', () => download('json'));
  byId('export-csv').addEventListener('click', () => download('csv'));
  importButton.addEventListener('click', async () => {
    if (busy || importing) return;
    const file = importFile.files[0];
    if (!file) { status('Choose a JSON backup first.'); return; }
    const revision = snapshot.revision;
    const mode = byId('import-mode').value;
    importing = importButton.disabled = true;
    try {
      if (file.size > 96 * 1024 * 1024) throw Error('Choose a JSON backup of 96 MB or less.');
      const apart = splitPhotos(await file.text().catch(() => ''));
      const { main, extras: backupExtras } = splitBackup(apart.rest);
      const records = parseBackup(main);
      if (mode === 'replace' && !confirm('Replace all watches in this browser with this backup?')) return;
      const done = await commit(() => db.restore(records, mode, revision), 'Backup imported.', 'vault_import', {import_status:mode},
        () => { reset(); importFile.value = ''; extras.importExtras(backupExtras, mode); });
      if (done && apart.photos) {
        const result = await photos.importAll(apart.photos, mode, new Set(snapshot.watches.map(w => w.id)), thumbFromBlob);
        status('Backup imported. ' + result.added + (result.added === 1 ? ' photo' : ' photos') + ' restored.' + (result.skipped ? ' ' + result.skipped + ' skipped.' : ''));
      }
    } catch (error) { fail(error); }
    finally {
      importing = false;
      importButton.disabled = false;
    }
  });
  byId('clear-vault').addEventListener('click', () => {
    if (confirm('Clear all watches and service records from this browser? Export a JSON backup first to keep a copy.')) {
      commit(() => db.clear(snapshot.revision), 'Vault cleared.', null, null, () => { reset(); extras.clear(); photos.clear().catch(() => {}); });
    }
  });
  window.addEventListener('storage', event => {
    if (!ownsKey(event.key)) return;
    const previous = snapshot?.revision;
    reload();
    if (snapshot && !snapshot.error && previous !== snapshot.revision) {
      status(['The collection changed in another tab. Reopen any active edit before saving.', collectionNotice(snapshot)].filter(Boolean).join(' '));
    }
  });
  byId('vault-charts').addEventListener('vaultchartview', e => track('vault_chart_view', {chart_type:e.detail.chart_type}));
  document.addEventListener('collectionchange', reload);
  reload();
  if (snapshot) track('collector_vault_view', {page_type:'collector_vault'});
})();
