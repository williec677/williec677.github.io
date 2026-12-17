import { backupText, collectionNotice, dollarsToCents, moneyInput, needsBackup,
  openCollection, ownsKey, today, vaultCSV, vaultEdit } from '../watch-search/collection-store.js';
import { button, itemOf, make } from '../watch-search/collection-actions.js';
import { loadPhotos, watchPhoto } from '../watch-search/photos.js';
import { searchCatalogue } from '../watch-search/search-box.js';
import { display, referenceKey } from '../watch-search/lookup.js';
import { openPhotoStore, withPhotos } from '../assets/js/vault-photos.js';
import { openExtras, withExtras } from '../assets/js/vault-wear-log.js';
import { collectionValue, formatValue, retailPrices } from './values.mjs';
import { setupInstall, setupWorker } from './install.js';
import { setupWishlist } from './wishlist-view.js';

const byId = id => document.getElementById(id);
const db = openCollection();
const prices = retailPrices(JSON.parse(byId('retail-data').textContent));
const query = byId('query');
const addForm = byId('add-form');
const valueDialog = byId('value-dialog');
const valueForm = byId('value-form');
const watchName = watch => [watch.brand, watch.model].filter(Boolean).join(' ') || 'Unidentified watch';
const tabs = ['collection', 'add', 'wishlist', 'more'];
const pageSize = 10;
let state, photos, catalogue, photoData, photoRefresh;
let tab = 'collection', selected, editing, duplicateRevision;
let results = [], shown = 0, searchTimer, searchRequest = 0;

function message(node, text = '') {
  node.textContent = text;
  node.hidden = !text;
}

const status = text => message(byId('status'), text);
const wishlist = setupWishlist({ status });
setupInstall({ banner: byId('install-banner'), more: byId('install-more') });
setupWorker({
  notice: byId('update'), reload: byId('reload'), status,
  editing: () => wishlist.editing() || valueDialog.open || !addForm.hidden || tab === 'add' && query.value.length > 0
});

function showTab(next, { focus = true } = {}) {
  tab = next;
  for (const name of tabs) {
    byId(name).hidden = name !== next;
    const control = document.querySelector('.tab-bar [data-open="' + name + '"]');
    if (name === next) control.setAttribute('aria-current', 'page');
    else control.removeAttribute('aria-current');
  }
  byId('install-banner').classList.toggle('outside-collection', next !== 'collection');
  window.scrollTo(0, 0);
  if (focus) {
    if (next === 'add') (addForm.hidden ? query : byId('confirmation')).focus();
    else byId(next + '-title').focus();
  }
}

document.querySelectorAll('[data-open]').forEach(control => control.addEventListener('click', () => {
  status('');
  showTab(control.dataset.open);
}));

function photoOf(watch, size = 76) {
  const owner = photos?.thumb(watch.id);
  if (owner) {
    const figure = make('figure', undefined, 'watch-photo');
    const img = make('img');
    img.src = owner;
    img.alt = 'Owner photo';
    img.width = img.height = size;
    figure.append(img);
    return figure;
  }
  // The shared private view warms the same approved public thumbnails for everyone.
  return watchPhoto(watch, { size, data: photoData, context: catalogue, caption: true, privateView: true });
}

function render() {
  const { watches, error } = state;
  const { total, missing, values } = collectionValue(watches, prices);
  byId('total').textContent = total == null ? '—' : formatValue(total);
  byId('count').textContent = error ? '' : watches.length + (watches.length === 1 ? ' watch' : ' watches');
  byId('missing').textContent = missing === 1 && watches.length === 1 ? '1 watch has no value yet'
    : missing ? missing + ' of ' + watches.length + ' watches have no value yet' : '';
  byId('empty').hidden = Boolean(error || watches.length);
  byId('backup-reminder').hidden = !needsBackup(state);
  byId('export-json').disabled = byId('export-csv').disabled = Boolean(error);
  const list = byId('watches');
  const focusId = list.contains(document.activeElement) ? document.activeElement.dataset.watch : null;
  list.replaceChildren(...watches.map((watch, index) => {
    const { cents, label } = values[index];
    const card = make('li', undefined, 'card');
    const open = button('', () => openValue(watch));
    open.dataset.watch = watch.id;
    open.append(make('strong', watchName(watch)));
    if (watch.reference) open.append(make('span', watch.reference, 'reference'));
    open.append(make('span', cents == null ? label : formatValue(cents), 'watch-value'));
    if (cents != null) open.append(make('span', label, 'reference'));
    card.append(photoOf(watch), open);
    return card;
  }).reverse());
  if (focusId) list.querySelector('[data-watch="' + focusId + '"]')?.focus({ preventScroll: true });
}

function reloadCollection() {
  try { state = db.load(); }
  catch (error) { state = { error: error.message, watches: [] }; }
  render();
  const note = collectionNotice(state);
  if (note) status(note);
}

async function latestPhotos() {
  if (!photoRefresh) {
    photoRefresh = (async () => {
      const next = openPhotoStore();
      await next.init();
      const previous = photos;
      photos = next;
      render();
      if (previous) {
        for (const { id } of state.watches) {
          for (const url of [previous.thumb(id), previous.full(id)]) if (url) URL.revokeObjectURL(url);
        }
      }
      return next;
    })().finally(() => { photoRefresh = undefined; });
  }
  return photoRefresh;
}

function openValue(watch) {
  editing = { watch, revision: state.revision };
  byId('value-watch').textContent = watchName(watch);
  valueForm.elements.estimate.value = moneyInput(watch.estimate);
  message(byId('value-error'));
  valueDialog.showModal();
}

byId('cancel-value').addEventListener('click', () => valueDialog.close());
valueDialog.addEventListener('cancel', event => {
  if (byId('save-value').disabled) event.preventDefault();
});
valueForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = byId('save-value');
  if (submit.disabled) return;
  submit.disabled = byId('cancel-value').disabled = true;
  try {
    const { watch, revision } = editing;
    const valuation = dollarsToCents(valueForm.elements.estimate.value);
    state = await db.update(vaultEdit({ valuation, estimateDate: valuation == null ? '' : today() }, watch), revision);
    valueDialog.close();
    render();
    status('Value saved.');
  } catch (error) {
    reloadCollection();
    message(byId('value-error'), error.message);
  } finally { submit.disabled = byId('cancel-value').disabled = false; }
});

function appendResults() {
  const rows = results.slice(shown, shown + pageSize).map(record => {
    const row = make('li', undefined, 'card');
    const pick = button('', () => openAdd(record));
    pick.append(make('strong', watchName({ brand: record.maker, model: record.model || record.collection })),
      make('span', record.reference, 'reference'));
    const details = [record.dial, record.bracelet].filter(Boolean).map(display).join(' · ');
    if (details) pick.append(make('span', details, 'reference'));
    row.append(photoOf(record), pick);
    return row;
  });
  byId('results').append(...rows);
  shown += rows.length;
  byId('more-results').hidden = shown >= results.length;
  return rows[0]?.querySelector('button');
}

function preloadCatalogue() {
  return Promise.all([searchCatalogue(), loadPhotos().catch(() => undefined)]).then(([data, images]) => {
    catalogue = data;
    photoData = images;
  });
}

function search({ immediate = false } = {}) {
  clearTimeout(searchTimer);
  const request = ++searchRequest;
  const text = query.value.trim();
  byId('results').replaceChildren();
  byId('more-results').hidden = true;
  message(byId('search-status'));
  if (text.length < 2) return;
  searchTimer = setTimeout(async () => {
    try {
      if (!catalogue) await preloadCatalogue();
      if (request !== searchRequest) return;
      const match = catalogue.lookup.query(text);
      // A brand search starts with one result from each family.
      const families = new Set();
      const first = [], rest = [];
      for (const watch of match.watches) {
        if (!match.brandOnly || !families.has(watch.collection)) first.push(watch);
        else rest.push(watch);
        families.add(watch.collection);
      }
      results = first.concat(rest);
      shown = 0;
      message(byId('search-status'), results.length ? results.length + (results.length === 1 ? ' match' : ' matches')
        : 'No matches. Try another search or add your watch manually.');
      appendResults();
    } catch {
      if (request === searchRequest) message(byId('search-status'), 'Search is unavailable. You can still add a watch manually.');
    }
  }, immediate ? 0 : 100);
}

query.addEventListener('focus', () => { if (!catalogue) preloadCatalogue().catch(() => {}); });
query.addEventListener('input', () => search());
query.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    const first = byId('results').querySelector('button');
    if (first) first.focus();
    else search({ immediate: true });
  }
});
byId('more-results').addEventListener('click', () => appendResults()?.focus());
byId('manual').addEventListener('click', () => openAdd());

function openAdd(record) {
  selected = record;
  duplicateRevision = undefined;
  const title = byId('confirmation');
  title.textContent = record ? 'Is this your watch?' : 'Add a watch manually';
  addForm.reset();
  addForm.elements.model.required = !record;
  byId('identity').hidden = Boolean(record);
  byId('selected').replaceChildren();
  if (record) {
    byId('selected').append(make('p', watchName({ brand: record.maker, model: record.model || record.collection })),
      make('p', record.reference), photoOf(record, 108));
    const details = [record.dial, record.bracelet, record.case_size_mm && record.case_size_mm + ' mm']
      .filter(Boolean).map(display).join(' · ');
    if (details) byId('selected').append(make('p', details));
  }
  byId('save-watch').textContent = 'Add to My Collection';
  message(byId('add-error'));
  byId('search').hidden = true;
  addForm.hidden = false;
  if (record) title.focus();
  else addForm.elements.brand.focus();
}

function closeAdd({ focus = true } = {}) {
  addForm.hidden = true;
  byId('search').hidden = false;
  if (focus) query.focus();
}

byId('cancel-add').addEventListener('click', () => closeAdd());
addForm.addEventListener('input', () => {
  duplicateRevision = undefined;
  byId('save-watch').textContent = 'Add to My Collection';
  message(byId('add-error'));
});
addForm.addEventListener('submit', async event => {
  event.preventDefault();
  const submit = byId('save-watch');
  if (submit.disabled) return;
  submit.disabled = byId('cancel-add').disabled = true;
  try {
    const current = db.load();
    if (current.error) throw Error(current.error);
    const fields = addForm.elements;
    const item = selected ? itemOf(selected, photoData) : {
      brand: fields.brand.value.trim(), model: fields.model.value.trim(), reference: fields.reference.value.trim(),
      source: 'manual'
    };
    if (!item.model) throw Error('Enter the model or name of your watch.');
    const purchase = dollarsToCents(fields.price.value);
    const reference = referenceKey(item.reference);
    if (reference && duplicateRevision !== current.revision &&
        current.watches.some(watch => referenceKey(watch.reference) === reference)) {
      duplicateRevision = current.revision;
      message(byId('add-error'), 'Already in your collection. Add another?');
      submit.textContent = 'Add another';
      return;
    }
    state = await db.add({ ...item, purchase, purchase_date: fields.date.value }, current.revision);
    closeAdd({ focus: false });
    query.value = '';
    search();
    render();
    showTab('collection');
    status('Watch added.');
  } catch (error) {
    message(byId('add-error'), error.message);
  } finally { submit.disabled = byId('cancel-add').disabled = false; }
});

async function download(format) {
  try {
    const current = db.load();
    if (current.error) throw Error(current.error);
    const json = format === 'json';
    const content = json
      ? withPhotos(withExtras(backupText(current, today()), openExtras().load()), await (await latestPhotos()).exportAll())
      : vaultCSV(current);
    const url = URL.createObjectURL(new Blob([content], { type: json ? 'application/json' : 'text/csv;charset=utf-8' }));
    const link = make('a');
    link.href = url;
    link.download = 'MrTicTocTalk-Vault.' + format;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    let note = 'Your export is ready to download.';
    if (json) {
      try { state = await db.markBackedUp(current.revision); }
      catch { note += ' The backup reminder could not be updated.'; }
      render();
    }
    status(note);
  } catch (error) { status(error.message); }
}

for (const format of ['json', 'csv']) {
  byId('export-' + format).addEventListener('click', () => download(format));
}
const updateOnline = () => { byId('offline').hidden = navigator.onLine; };
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);
window.addEventListener('storage', event => { if (ownsKey(event.key)) reloadCollection(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    reloadCollection();
    wishlist.reload();
    latestPhotos().catch(() => {});
  }
});

showTab('collection', { focus: false });
updateOnline();
reloadCollection();
latestPhotos().catch(() => {});
preloadCatalogue().then(render).catch(() => {});
