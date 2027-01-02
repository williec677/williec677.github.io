// vault-app-file-version:56
import { ensureVaultSecurity, isLocked, startVaultSecurity, subscribe as subscribeVaultLock } from './vault-security-gate.js';
import { backupNeeded, noteChange, trackPhotoStore, vaultHasData, verifiedBackupDate } from './vault-backup-token.js';
import { runExclusive } from './vault-exclusive.js';
import { collectionValue, formatValue } from './values.mjs';
import {
  readArchive, recordArchiveEvent, archiveWatch, unarchiveWatch, splitArchive, reasonLabel, moveWishlistToCollection,
  valueCategories, backupStatusText, storageText
} from './vault-organize.mjs';

const BINDERS = 'mrtictoctalk:app-binders:v1';
const HISTORY = 'mrtictoctalk:app-value-history:v1';
const PREFS = 'mrtictoctalk:app-prefs:v1';
const EXPORT_STATUS = 'mrtictoctalk:app-export-status:v1';
function readLocal(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}
function savePreference(key, value) {
  try {
    const current = readLocal(PREFS, {});
    current[key] = value;
    localStorage.setItem(PREFS, JSON.stringify(current));
  } catch { /* Preferences remain in memory if storage is full. */ }
}

const COLLECTION_KEYS = ['mrtictoctalk:collection:v1', 'mrtictoctalk:/collector-vault/:v2', 'mrtictoctalk:my-collection'];
const LEGACY_COLLECTION_PREFIX = 'mrtictoctalk:/collector-vault/:v1:';
function hasStoredCollection() {
  try {
    for (const key of COLLECTION_KEYS) if (localStorage.getItem(key)) return true;
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith(LEGACY_COLLECTION_PREFIX)) return true;
    }
  } catch { /* Storage unavailable. */ }
  return false;
}
function ownsKey(key) {
  return typeof key === 'string' && (COLLECTION_KEYS.includes(key) || key.startsWith(LEGACY_COLLECTION_PREFIX));
}
const fallbackNewId = () => (globalThis.crypto?.randomUUID?.() ?? (Date.now().toString(36) + Math.random().toString(36).slice(2, 10)));
const fallbackToday = () => new Date().toISOString().slice(0, 10);

let collectionNotice, dollarsToCents, longDate, moneyInput, needsBackup, newId = fallbackNewId,
  openCollection, today = fallbackToday, vaultEdit, db;
let storeRequest;
const storeReady = () => Boolean(db);
function ensureStore() {
  if (db) return Promise.resolve(db);
  storeRequest ??= import('../watch-search/collection-store.js').then(mod => {
    ({ collectionNotice, dollarsToCents, longDate, moneyInput, needsBackup, newId, openCollection, today, vaultEdit } = mod);
    db = openCollection();
    return db;
  }).catch(err => { storeRequest = undefined; throw err; });
  return storeRequest;
}

let normalizeBinders, renderChart, signedValue, snapshot;
let portfolioRequest;
const portfolioReady = () => Boolean(renderChart);
function ensurePortfolio() {
  if (renderChart) return Promise.resolve();
  portfolioRequest ??= import('./portfolio.mjs').then(mod => {
    ({ normalizeBinders, renderChart, signedValue, snapshot } = mod);
  }).catch(err => { portfolioRequest = undefined; throw err; });
  return portfolioRequest;
}

// Catalogue, photo, discovery, price and Wishlist view modules load on demand (see loadCatalogueTools),
// so an empty first visit does not download the lookup and search library before the first screen.
if (!document.querySelector('link[href="/app/vault-secondary.css"]')) { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/app/vault-secondary.css'; document.head.append(l); }
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
function button(label, action, className) {
  const control = make('button', label, className);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}
const caption = value => String(value ?? '').replace(/\s+[-–—]+\s+/g, ' · ');
const referenceKey = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
let completion, meter, setupFilters, itemOf, clearPhotoAfterIdentityEdit, exactRecord, loadPhotos, photoFor, watchPhoto, loadAllPhotoShards,
  priceIndex, renderPricePanel, valueCategory;
let toolsRequest;
function loadMarketTiersCss() {
  if (document.querySelector('link[href="/assets/css/market-tiers.css"]')) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = '/assets/css/market-tiers.css';
  document.head.append(link);
}
function loadCatalogueTools() {
  loadMarketTiersCss();
  toolsRequest ??= Promise.all([
    import('./discovery.js'), import('../watch-search/collection-actions.js'),
    import('../watch-search/photos.js'), import('./prices.mjs')
  ]).then(([discovery, actions, photos, pricesModule]) => {
    ({ completion, meter, setupFilters } = discovery);
    ({ itemOf } = actions);
    ({ clearPhotoAfterIdentityEdit, exactRecord, loadPhotos, photoFor, watchPhoto, loadAllPhotoShards } = photos);
    ({ priceIndex, renderPricePanel, valueCategory } = pricesModule);
    if (catalogue && !privateDataHidden()) render();
  }).catch(error => { toolsRequest = undefined; throw error; });
  return toolsRequest;
}
const toolsReady = () => Boolean(watchPhoto && completion && meter);

const byId = id => document.getElementById(id);
startVaultSecurity({ reload: () => { reloadCollection(); latestPhotos().catch(() => {}); } });
const preparePhoto = async file => (await import('../assets/js/vault-photos.js')).preparePhoto(file);
let prices, wrist;
let wristRequest, wristRevision = 0;
function loadWrist() {
  wristRequest ??= import('./wrist.js').then(module => {
    wrist = module;
    wristRevision++;
    module.setupWrist({ rerender: () => { wristRevision++; render(); }, catalogue: () => catalogue, browse: browseBrand });
    render();
  }).catch(() => { wristRequest = undefined; });
}
async function browseBrand(name) {
  destination = 'collection';
  navigateTab('add');
  try {
    await preloadCatalogue();
    await preloadCatalogueExtras();
    if (filters && filters.brand !== name) {
      byId('reset-facets').click();
      filters.chooseBrand(name);
    }
    byId('search-status').scrollIntoView({ block: 'start' });
  } catch { status('The catalogue could not be loaded. Try again.'); }
}
const query = byId('query');
const addForm = byId('add-form');
const valueDialog = byId('value-dialog');
const valueForm = byId('value-form');
const deleteForm = byId('value-delete');
const watchName = watch => caption([watch.brand, watch.model].filter(Boolean).join(' ')) || 'Unidentified watch';
const tabs = ['home', 'collection', 'add', 'wishlist', 'more'];
const pageSize = 12;
const pendingResultPhotos = [];
let resultPhotoTimer = 0;
function afterPaint(fn) {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(fn, 0)));
}
function scheduleResultPhotos() {
  if (resultPhotoTimer) return;
  resultPhotoTimer = 1;
  afterPaint(() => {
    resultPhotoTimer = 0;
    if (!watchPhoto) return;
    const batch = pendingResultPhotos.splice(0);
    for (const { slot, record } of batch) {
      if (!slot.isConnected) continue;
      const fig = photoOf(record, { owner: false, privateView: false });
      const img = fig.querySelector?.('img');
      if (img) img.decoding = 'async';
      slot.replaceWith(fig);
    }
  });
}
let filters, progress = { ids: new Set(), brands: new Map() };
let shoppingRequest;
let state, photos, catalogue, photoData, photoRefresh, catalogueRequest, catalogueExtrasRequest, observationsData;
let tab = 'home', view, editing, duplicateRevision, savingWatch = false, photoBusy = false;
let destination = 'collection', range = 90, points = [], onboardingStep = 0;
const prefs = readLocal(PREFS, {});
let layout = prefs.layout === 'list' ? 'list' : 'grid';
let onboarded = prefs.onboarded === true;
let unvalued = false, selecting = false, binderOperation;
const selection = new Set();
const FALLBACK_LABELS = { 'Personal estimate': 'Personal Estimate', 'Purchase price': 'Owner Purchase Price', 'Official MSRP': 'Official Retail (MSRP)', Retail: 'Official Retail (MSRP)' };
const sourceLabel = label => valueCategory ? valueCategory(label) : (FALLBACK_LABELS[label] ?? label);
// Audit 5 interim label (f): a Rolex search result whose retail price was observed before 2027 still shows that
// price, but says it is the last verified retail price, gives that record's own observation date, and says the
// 2027 pricing check is pending. Other rows keep their usual label. Owned watch cards are not changed.
const pendingDateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
function searchPriceLabel(price, entry = price) {
  const date = typeof entry?.observed_date === 'string' ? entry.observed_date : '';
  if (entry?.brand === 'Rolex' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date < '2027-01-01') {
    const shown = pendingDateFormat.format(new Date(date + 'T00:00:00Z'));
    if (shown !== 'Invalid Date') return 'Last verified retail price, observed ' + shown + ', 2027 pricing verification pending';
  }
  return sourceLabel(price.label);
}
const chartElements = {
  chart: byId('value-chart'), line: byId('chart-line'), area: byId('chart-area'),
  marker: byId('chart-marker'), readout: byId('chart-readout'), change: byId('value-change')
};
let activeDialog;
let closedDialogSlot = false;
const ownershipKey = 'mrtictoctalk:app-dismissed-ownership:v1';
let dismissedConflict, currentConflict;
try { dismissedConflict = localStorage.getItem(ownershipKey); } catch { /* Dismiss for the current session. */ }
let results = [], shown = 0, searchTimer, searchRequest = 0;

function message(node, text = '') {
  node.textContent = text;
  node.hidden = !text;
}

const status = (text = '') => { byId('status').textContent = text; };
let wishlistView, wishlistViewRequest;
function loadWishlistView() {
  wishlistViewRequest ??= loadCatalogueTools().then(() => import('./wishlist-view.js')).then(({ setupWishlist }) => {
    wishlistView = setupWishlist({ priceFor: watch => { const record = exactRecord(watch, catalogue); return prices?.forRecord(record) ?? prices?.forExactRecord?.(record) ?? null; },
      status, showDialog, closeDialog, requestClose,
      photoOf: watch => photoOf(watch, { owner: false }), shoppingLink, startSearch: () => startAdd('wishlist'),
      compare: watch => openCardCompare(watch),
      moveToCollection: (watch, control) => moveWantedToCollection(watch, control) });
    return wishlistView;
  }).catch(error => { wishlistViewRequest = undefined; throw error; });
  return wishlistViewRequest;
}
const wishlistUnavailable = () => status('The Wishlist could not be loaded. Try again.');
const wishlist = {
  reload: () => { if (wishlistView) wishlistView.reload(); },
  load: () => loadWishlistView().then(view => view.reload()).catch(wishlistUnavailable),
  open: watch => loadWishlistView().then(view => view.open(watch)).catch(wishlistUnavailable),
  remove: async watch => (await loadWishlistView()).remove(watch),
  quickAdd: async item => (await loadWishlistView()).quickAdd(item),
  editing: () => wishlistView?.editing() ?? false
};
function savedWishlist() {
  try {
    const saved = JSON.parse(localStorage.getItem('mrtictoctalk:app-wishlist:v1') ?? '[]');
    return Array.isArray(saved) ? saved : [];
  } catch { return [{}]; }
}
const hasWishlist = () => savedWishlist().length > 0;
let backup, loadingBackup;
async function loadBackup() {
  if (backup || loadingBackup) return;
  loadingBackup = true;
  try {
    // More can open before the collection store module has finished loading. Backup and bundle tools
    // must receive the real database handle, never undefined.
    const database = await ensureStore();
    const { setupBackup } = await import('./backup.js');
    backup = setupBackup({
      db: database, latestPhotos, reload: reloadCollection, refreshControls: refreshBackupControls,
      reloadWishlist: () => { wishlist.load(); warmCollection(); }
    });
    const { setupBundleTools } = await import('./backup.js');
    setupBundleTools({ db: database, latestPhotos, reload: reloadCollection, reloadWishlist: () => { wishlist.load(); warmCollection(); } });
    byId('backup-feedback').textContent = '';
    refreshBackupControls();
  } catch {
    byId('backup-feedback').textContent = 'Backup tools unavailable. Reopen More to retry.';
  } finally {
    loadingBackup = false;
  }
}

let eraseRequest, installRequest, workerRequested = false;
let coldSplitSearchBusy = false;
let deferredWorkerAfterSearch = false;
function ensureErase() {
  eraseRequest ??= Promise.all([import('./erase.js'), ensureStore()]).then(([mod, database]) => mod.setupErase({ db: database, latestPhotos, status })).catch(() => { eraseRequest = undefined; });
  return eraseRequest;
}
function ensureInstall() {
  installRequest ??= import('./install.js').then(mod => {
    mod.setupInstall({ banner: byId('install-banner'), more: byId('install-more'), status, showSteps: steps => {
      byId('install-steps').replaceChildren(...steps.map(step => make('li', step)));
      showDialog(byId('install-dialog'));
    } });
    return mod;
  }).catch(() => { installRequest = undefined; });
  return installRequest;
}
window.addEventListener('beforeinstallprompt', () => { ensureInstall(); }, { once: true });
byId('close-install').addEventListener('click', requestClose);
byId('close-preview').addEventListener('click', requestClose);
function loadInstallWorker(opts) {
  if (workerRequested) return;
  workerRequested = true;
  import('./install.js').then(mod => mod.setupWorker(opts)).catch(() => { workerRequested = false; });
}
const registerVaultWorker = () => {
  const opts = {
    notice: byId('update'), reload: byId('reload'), status,
    editing: () => backup?.editing() || Boolean(activeDialog) || photoBusy || !addForm.hidden || tab === 'add' && query.value.length > 0
  };
  if (typeof setupWorker === 'function') return setupWorker(opts);
  return loadInstallWorker(opts);
};
const scheduleVaultWorker = () => {
  if (navigator.serviceWorker?.controller) {
    registerVaultWorker();
    return;
  }
  const run = () => {
    const start = () => {
      if ((typeof coldSplitSearchBusy !== 'undefined' && coldSplitSearchBusy) || (typeof tab !== 'undefined' && tab === 'add')) {
        deferredWorkerAfterSearch = true;
        return;
      }
      if (catalogueRequest && !catalogue) catalogueRequest.catch(() => {}).finally(() => setTimeout(registerVaultWorker, 0));
      else registerVaultWorker();
    };
    setTimeout(start, 800);
  };
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
};
scheduleVaultWorker();

const formSnapshot = form => JSON.stringify([...new FormData(form)]
  .filter(([, value]) => !(value instanceof File) || value.name)
  .map(([key, value]) => [key, value instanceof File ? [value.name, value.size] : value]));

function showDialog(dialog, form, busy = () => false) {
  const token = newId();
  const before = form && formSnapshot(form);
  const entry = { ...history.state, vaultTab: tab, vaultDialog: token };
  delete entry.vaultClosedDialog;
  pushEntry(entry);
  activeDialog = {
    dialog, token, busy, index: history.state.vaultIndex,
    dirty: () => form && before !== formSnapshot(form)
  };
  dialog.showModal();
}

function mayCloseDialog() {
  return activeDialog && !activeDialog.busy() &&
    (!activeDialog.dirty() || window.confirm('Discard changes?'));
}

function closeDialog() {
  const { dialog, token } = activeDialog;
  activeDialog = undefined;
  // Retire the slot synchronously. Starting a history traversal here can interrupt a reload.
  if (history.state?.vaultDialog === token) {
    const { vaultDialog, ...entry } = history.state;
    history.replaceState({ ...entry, vaultClosedDialog: true }, '');
    closedDialogSlot = true;
  }
  dialog.close();
}

function requestClose() {
  if (mayCloseDialog()) closeDialog();
}

for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    requestClose();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const controls = [...dialog.querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]')]
      .filter(control => control.getClientRects().length > 0);
    const first = controls[0], last = controls.at(-1);
    if (!first || document.activeElement !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  });
}

function showTab(next, { focus = true, focusSearch = true } = {}) {
  tab = next;
  if (next === 'more') { ensureVaultSecurity(); ensureErase(); ensureInstall(); ensureStore(); loadBackup(); }
  if (next === 'collection') { ensureStore(); ensurePortfolio(); }
  if (next === 'wishlist') {
    if (!wishlistView && !savedWishlist().length) {
      byId('add-wanted').hidden = byId('manual-wanted').hidden = false;
      byId('empty-wishlist').hidden = false;
    }
    wishlist.load();
  }
  if ((next === 'wishlist' || next === 'collection') && !toolsReady()) {
    loadCatalogueTools().then(() => { if (next === 'wishlist') wishlist.load(); }).catch(() => {});
  }
  view = history.state?.vaultView;
  if (next === 'add') { setAddDestination(history.state?.vaultAddDestination ?? 'collection'); if (!catalogue) preloadSearchRouter(); }
  for (const name of tabs) {
    byId(name).hidden = Boolean(view) || name !== next;
    const control = document.querySelector('.tab-bar [data-open="' + name + '"]');
    if (name === next) control.setAttribute('aria-current', 'page');
    else control.removeAttribute('aria-current');
  }
  byId('pushed').hidden = !view;
  if (view) renderView();
  if (tab === 'add' && !view && addForm.hidden) refreshBrowse();
  window.scrollTo(0, 0);
  if (!focus) return;
  if (view) byId('pushed-title').focus();
  else if (next === 'add' && focusSearch) (addForm.hidden ? query : byId('confirmation')).focus();
  else byId(next + '-title').focus();
}

function pushEntry(entry) {
  entry.vaultIndex = history.state.vaultIndex + (closedDialogSlot ? 0 : 1);
  if (closedDialogSlot) history.replaceState(entry, '');
  else history.pushState(entry, '');
  closedDialogSlot = false;
}

function navigateTab(next, addDestination = 'collection') {
  if (next !== tab || view || next === 'add' && addDestination !== destination) {
    pushEntry({ vaultTab: next, vaultHasPreviousTab: true,
      ...(next === 'add' && { vaultAddDestination: addDestination }) });
  }
  showTab(next);
}

function openView(type, id, parentTab = tab) {
  pushEntry({ vaultTab: parentTab, vaultView: { type, id }, vaultHasPreviousTab: true,
    ...(parentTab === 'add' && { vaultAddDestination: destination }) });
  showTab(parentTab);
}

// A fragment navigation would replace the Vault history state with null.
document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  byId('main').focus();
});

byId('back-view').addEventListener('click', () => history.back());

window.addEventListener('popstate', event => {
  const entry = event.state;
  const next = tabs.includes(entry?.vaultTab) ? entry.vaultTab : 'home';
  const sameView = entry?.vaultView?.id === view?.id && entry?.vaultView?.type === view?.type;
  const sameDestination = next !== 'add' || (entry?.vaultAddDestination ?? 'collection') === destination;
  const wasClosedSlot = closedDialogSlot;
  closedDialogSlot = Boolean(entry?.vaultClosedDialog);
  if (activeDialog) {
    if (entry?.vaultDialog === activeDialog.token) return;
    if (!mayCloseDialog()) {
      // Return to the original dialog entry without adding a step or losing Forward history.
      const destination = entry?.vaultIndex ?? activeDialog.index - 1;
      history.go(activeDialog.index - destination || 1);
      return;
    }
    closeDialog();
  }
  if (entry?.vaultDialog) {
    const { vaultDialog, ...base } = entry;
    history.replaceState({ ...base, vaultClosedDialog: true }, '');
    closedDialogSlot = true;
  }
  if (wasClosedSlot && !closedDialogSlot && next === tab && sameView && sameDestination && entry?.vaultHasPreviousTab) {
    history.back();
    return;
  }
  if (next !== tab || !sameView || !sameDestination) {
    status('');
    showTab(next, { focusSearch: false });
  }
});

document.querySelectorAll('[data-open]').forEach(control => control.addEventListener('click', () => {
  status('');
  if (control.dataset.open === 'add') startAdd('collection');
  else navigateTab(control.dataset.open);
}));

function photoOf(watch, { large = false, credit = false, owner = true, privateView = true } = {}) {
  const source = owner && (large ? photos?.full(watch.id) : photos?.thumb(watch.id));
  const size = large ? 340 : 160;
  if (source) {
    const figure = make('figure', undefined, 'watch-photo owner-photo');
    const img = make('img');
    img.src = source;
    img.alt = 'Owner photo';
    img.width = img.height = size;
    figure.append(img);
    return figure;
  }
  if (!watchPhoto) return make('figure', undefined, 'watch-photo');
  const figure = watchPhoto(watch, { size, data: photoData, context: catalogue, privateView, caption: credit && !privateView });
  if (privateView && credit && photoData) {
    const photo = photoFor(watch, photoData, catalogue);
    if (photo.matched) {
      const creditLine = make('p', undefined, 'photo-credit');
      const link = make('a', caption('Image: ' + photo.credit + (photo.kind === 'open_license' ? ', ' + photo.license : '')));
      link.href = '/photo-credits/#' + photo.matched;
      creditLine.append(link);
      const img = figure.querySelector('img');
      img.addEventListener('load', () => {
        if (img.src.startsWith('blob:')) figure.append(creditLine);
      });
    }
  }
  return figure;
}

function shoppingLink(watch) {
  const root = make('div', undefined, 'shopping');
  shoppingRequest ??= Promise.all([
    import('./price-search.mjs'),
    fetch('../watch-search/lookup/nicknames.json', { credentials: 'same-origin' })
      .then(response => response.ok ? response.json() : [])
      .catch(() => [])
  ]);
  shoppingRequest.then(([module, names]) => {
    renderShoppingLink(root, watch, module, Array.isArray(names) ? names : []);
  }).catch(() => {
    shoppingRequest = undefined;
    root.textContent = 'Price search unavailable.';
  });
  return root;
}

function renderShoppingLink(root, watch, { priceSearch, priceSearchUrl }, nicknames) {
  const link = make('a', 'See current prices', 'secondary');
  const search = priceSearch(watch, exactRecord(watch, catalogue), nicknames);
  link.href = priceSearchUrl(search);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  const parts = [watch.brand ?? watch.maker, search.reference].map(value => String(value ?? '').trim()).filter(Boolean);
  const detail = make('p', (search.exact ? 'Searches ' : 'No reference number saved, so this searches ') +
    caption(parts.join(' ') || 'this watch') + (search.dial || search.metal ? ' (' + caption([search.dial, search.metal].filter(Boolean).join(', ')) + ')' : ''),
  'label shopping-query');
  const offline = make('p', 'Connect to the internet to see current prices.', 'label shopping-offline');
  link.addEventListener('click', event => {
    if (!navigator.onLine) event.preventDefault();
  });
  root.append(link, detail, offline);
}

function binderData() {
  if (!normalizeBinders) return { binders: [], assign: {} };
  return normalizeBinders(readLocal(BINDERS, {}), new Set(state.watches.map(watch => watch.id)));
}

function saveBinders(data) {
  localStorage.setItem(BINDERS, JSON.stringify(data));
}

// Phase 2 archive: archived watches stay saved but are left out of active counts, values and lists.
let showArchived = false;
let storageEstimate = null;
let storageEstimateAt = 0;
function archiveMap() {
  try { return readArchive(readLocal(PREFS, {})); } catch { return {}; }
}
function activeWatches() {
  return splitArchive(state?.watches ?? [], archiveMap()).active;
}
function archivedWatches() {
  return splitArchive(state?.watches ?? [], archiveMap()).archived;
}
function clearLegacyDecision(prefs, id) {
  if (!prefs.archive_legacy_kept) return;
  delete prefs.archive_legacy_kept[id];
  if (!Object.keys(prefs.archive_legacy_kept).length) delete prefs.archive_legacy_kept;
}
function saveArchive(next, id, event) {
  const current = readLocal(PREFS, {});
  clearLegacyDecision(current, id);
  current.archived = next;
  current.archive_status_history = recordArchiveEvent(current.archive_status_history, id, event);
  localStorage.setItem(PREFS, JSON.stringify(current));
}

function ownedEntries({ values } = collectionValue(activeWatches(), prices)) {
  const watches = activeWatches();
  return watches.map((watch, index) => ({ watch, ...values[index] })).reverse();
}

function archivedEntries() {
  const watches = archivedWatches();
  const { values } = collectionValue(watches, prices);
  return watches.map((watch, index) => ({ watch, ...values[index] })).reverse();
}


const collectionPhotoQueue = [];
const collectionPhotoQueued = new WeakSet();
const collectionPhotoHydrated = new WeakSet();
let collectionPhotoPump = 0;
let allPhotoShardsReady = false;
let photoShardLoadStarted = false;
let isScrolling = false;
let scrollIdleTimer = 0;
window.addEventListener('scroll', () => {
  isScrolling = true;
  clearTimeout(scrollIdleTimer);
  scrollIdleTimer = setTimeout(() => {
    isScrolling = false;
    kickCollectionPhotos();
  }, 160);
}, { passive: true });
function kickCollectionPhotos() {
  if (privateDataHidden()) {
    collectionPhotoQueue.length = 0;
    return;
  }
  if (collectionPhotoQueue.length && !collectionPhotoPump && allPhotoShardsReady && !isScrolling) {
    collectionPhotoPump = setTimeout(pumpCollectionPhotos, 0);
  }
}
function queueCollectionPhoto(slot, watch) {
  if (!slot || privateDataHidden() || collectionPhotoHydrated.has(slot) || collectionPhotoQueued.has(slot)) return;
  if (photos?.thumb(watch.id)) {
    const fig = photoOf(watch, { privateView: false });
    const img = fig.querySelector?.('img');
    if (img) img.decoding = 'async';
    slot.replaceChildren(fig);
    collectionPhotoHydrated.add(slot);
    return;
  }
  collectionPhotoQueued.add(slot);
  collectionPhotoQueue.push({ slot, watch });
  kickCollectionPhotos();
}
function pumpCollectionPhotos() {
  collectionPhotoPump = 0;
  if (privateDataHidden()) {
    for (const item of collectionPhotoQueue) collectionPhotoQueued.delete(item.slot);
    collectionPhotoQueue.length = 0;
    return;
  }
  if (!allPhotoShardsReady || isScrolling) return;
  const started = performance.now();
  let pumped = 0;
  while (collectionPhotoQueue.length && pumped < 2 && performance.now() - started < 6) {
    const next = collectionPhotoQueue.shift();
    collectionPhotoQueued.delete(next.slot);
    if (!next.slot.isConnected || collectionPhotoHydrated.has(next.slot)) continue;
    pumped++;
    const fig = photoOf(next.watch, { privateView: false });
    const img = fig.querySelector?.('img');
    if (img) img.decoding = 'async';
    next.slot.replaceChildren(fig);
    collectionPhotoHydrated.add(next.slot);
  }
  if (collectionPhotoQueue.length && !isScrolling && !privateDataHidden()) {
    collectionPhotoPump = setTimeout(pumpCollectionPhotos, 16);
  }
}

function ownedCard({ watch, cents, label }, { selectable = false, deferPhoto = false } = {}) {
  const li = make('li', undefined, 'card');
  const control = button('', () => {
    if (selectable && selecting) toggleSelected(watch.id);
    else openView('watch', watch.id);
  }, 'tile-main');
  control.dataset.watch = watch.id;
  const copy = make('span', undefined, 'tile-copy');
  copy.append(make('strong', watchName(watch)));
  if (watch.reference) copy.append(make('span', caption(watch.reference), 'reference'));
  copy.append(make('span', cents == null ? label : formatValue(cents), 'watch-value'));
  if (cents != null) copy.append(make('span', sourceLabel(label), 'reference'));
  if (deferPhoto) {
    const slot = make('span', undefined, 'watch-photo');
    control.append(slot, copy);
    queueCollectionPhoto(slot, watch);
  } else control.append(photoOf(watch), copy);
  if (selectable) {
    if (selecting) control.setAttribute('aria-pressed', String(selection.has(watch.id)));
    let hold, start;
    control.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || selecting) return;
      start = [event.clientX, event.clientY];
      hold = setTimeout(() => {
        selecting = true;
        toggleSelected(watch.id);
      }, 480);
    });
    control.addEventListener('pointermove', event => {
      if (start && Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 12) clearTimeout(hold);
    });
    for (const name of ['pointerup', 'pointercancel', 'pointerleave']) {
      control.addEventListener(name, () => clearTimeout(hold));
    }
    control.addEventListener('contextmenu', event => event.preventDefault());
  }
  li.append(control);
  if (!selectable || !selecting) {
    const shortcut = button('Compare', () => openCardCompare(watch), 'secondary card-compare');
    shortcut.setAttribute('aria-label', 'Compare ' + watchName(watch) + (watch.reference ? ' ' + watch.reference : ''));
    li.append(shortcut);
  }
  wrist?.decorateCard(li, watch);
  return li;
}

function countLabel(count) {
  return count + (count === 1 ? ' watch' : ' watches');
}

function compareValue(a, b) {
  return (b.cents ?? -1) - (a.cents ?? -1);
}

function renderBreakdown(watches) {
  byId('breakdown').hidden = !watches.length;
  const groups = new Map();
  for (const watch of watches) {
    const brand = watch.brand?.trim() || 'Unknown brand';
    const key = brand.toLowerCase();
    if (!groups.has(key)) groups.set(key, { brand, items: [] });
    groups.get(key).items.push(watch);
  }
  function row(name, items) {
    const card = make('section');
    card.append(make('strong', caption(name) + ' · ' + countLabel(items.length)));
    for (const [label, amounts] of [
      ['Paid', items.map(item => item.purchase)],
      ['Verified', items.map(item => prices?.forWatch(item)?.value?.cents)]
    ]) {
      const known = amounts.filter(amount => amount > 0);
      const total = known.reduce((sum, amount) => sum + BigInt(amount), 0n);
      const amount = known.length ? formatValue(total) + ' (' + known.length + ' of ' + items.length + ')' :
        label === 'Paid' ? 'Not recorded' : 'No verified prices yet';
      card.append(make('div', label + ' · ' + amount));
    }
    return card;
  }
  byId('brand-values').replaceChildren(row('All brands', watches),
    ...Array.from(groups.values()).sort((a, b) => a.brand.localeCompare(b.brand))
      .map(group => row(group.brand, group.items)));
}

function selectedVariants() {
  if (selection.size < 2 || selection.size > 3) return [];
  const records = state.watches.filter(watch => selection.has(watch.id))
    .map(watch => exactRecord(watch, catalogue));
  return records.every(Boolean) && new Set(records.map(record => record.id)).size === selection.size ? records : [];
}

byId('close-compare').addEventListener('click', requestClose);
let cardCompareRequest;
function openCardCompare(watch) {
  cardCompareRequest ??= import('./compare.js').then(({ setupCardCompare }) => {
    const load = () => preloadCatalogue();
    load.catalogue = () => catalogue;
    return setupCardCompare({
      loadCatalogue: load, recordFor: item => exactRecord(item, catalogue) ?? (item.catalogue_id ? null : null),
      nameOf: watchName, caption, specsOf: specificationFields,
      itemName: record => watchName(itemOf(record, photoData)),
      priceText: record => {
        const price = prices?.forRecord(record)?.value;
        return price?.cents > 0 ? formatValue(price.cents) + ' · ' + sourceLabel(price.label) : 'No verified price for this variant yet';
      },
      formatValue, showDialog, status
    });
  }).catch(error => { cardCompareRequest = undefined; status('Compare could not be loaded. Try again.'); throw error; });
  cardCompareRequest.then(open => open(watch)).catch(() => {});
}
byId('compare').addEventListener('click', () => {
  const records = selectedVariants();
  if (!records.length) return;
  const root = byId('variants');
  root.style.setProperty('--columns', records.length);
  root.replaceChildren();
  const specs = records.map(record => specificationFields(record));
  function line(label, values) {
    const group = make('div', undefined, 'compare-row');
    group.append(make('strong', label));
    for (const value of values) group.append(make('span', caption(value) || 'Not listed'));
    root.append(group);
  }
  line('Watch', records.map(record => watchName(itemOf(record, photoData))));
  line('Reference', records.map(record => record.reference));
  line('Verified price · USD', records.map(record => {
    const price = prices?.forRecord?.(record)?.value;
    return price?.cents > 0 ? formatValue(price.cents) + ' · ' + sourceLabel(price.label) : 'No verified price for this variant yet';
  }));
  for (const key of Object.keys(specs[0])) {
    const values = specs.map(fields => fields[key]);
    if (values.some(Boolean)) line(key, values);
  }
  showDialog(byId('comparison'));
});

const includePaid = byId('include-paid');

function renderSummary(watches) {
  const card = byId('share-card');
  // Once no purchase prices remain, sharing them needs a fresh opt in.
  if (!watches.some(watch => watch.purchase != null)) includePaid.checked = false;
  card.hidden = !watches.length || Boolean(state.error);
  if (card.hidden) return;
  const brands = new Map();
  const verified = [], purchases = [];
  for (const watch of watches) {
    const brand = caption(watch.brand || 'Unknown brand');
    brands.set(brand, (brands.get(brand) ?? 0) + 1);
    const value = prices?.forWatch(watch)?.value;
    if (value) verified.push(value.cents);
    if (watch.purchase != null) purchases.push(watch.purchase);
  }
  const total = amounts => amounts.length
    ? formatValue(amounts.reduce((sum, amount) => sum + BigInt(amount), 0n)) + ' (' + countLabel(amounts.length) + ')'
    : 'Unavailable';
  includePaid.disabled = !purchases.length;
  // Money amounts are optional for every share and stay off until the owner turns them on.
  const includeValues = byId('include-values');
  const showValues = Boolean(includeValues?.checked);
  includePaid.disabled = !purchases.length || !showValues;
  byId('share-text').textContent = [
    "Collector's Vault · " + countLabel(watches.length),
    ...[...brands].sort((a, b) => b[1] - a[1]).map(([brand, count]) => brand + ' · ' + count),
    catalogue ? progress.ids.size + ' of ' + catalogue.index.count + ' unique variants' : 'Catalogue unavailable',
    ...(showValues ? ['Verified value · ' + total(verified)] : []),
    // Purchase totals stay private unless the owner opts in, and only together with collection values.
    ...(showValues && includePaid.checked && purchases.length ? ['Purchase total · ' + total(purchases)] : [])
  ].join('\n');
  const fields = byId('share-fields');
  if (fields) fields.textContent = 'Included fields: watch count, brands, and catalogue progress' +
    (showValues ? ', collection value' : '') +
    (showValues && includePaid.checked && purchases.length ? ', purchase price total' : '') +
    '. Serial numbers are never included.';
}

includePaid.addEventListener('change', () => renderSummary(state.watches));
byId('include-values')?.addEventListener('change', () => renderSummary(state.watches));

byId('share-summary').addEventListener('click', async () => {
  const text = byId('share-text').textContent;
  const feedback = byId('share-status');
  feedback.textContent = '';
  try {
    if (navigator.share) await navigator.share({ text });
    else {
      await navigator.clipboard.writeText(text);
      feedback.textContent = 'Summary copied.';
    }
  } catch (error) {
    if (error.name !== 'AbortError') feedback.textContent = 'Select the summary text to copy it.';
  }
});

function renderHome(entries, totals) {
  renderBreakdown(activeWatches());
  const { total, missing } = totals;
  const { error } = state;
  const watches = activeWatches();
  byId('total').textContent = total == null ? 'No value yet' : formatValue(total);
  byId('total').classList.toggle('no-value', total == null);
  const tracked = entries.filter(entry => entry.tracked);
  const verifiedTotal = tracked.reduce((sum, entry) => sum + BigInt(entry.cents), 0n);
  message(byId('coverage'), !error && watches.length ?
    (watches.length - missing) + ' of ' + watches.length + ' valued' +
    (tracked.length ? ' · ' + formatValue(verifiedTotal) + ' from verified prices' : '') : '');
  byId('value-method').hidden = total == null;
  byId('value-change').hidden = total == null;
  byId('count').textContent = error ? '' : countLabel(watches.length);
  const hint = byId('missing');
  hint.hidden = !missing;
  hint.textContent = countLabel(missing) + (missing === 1 ? ' has' : ' have') + ' no value yet. Add estimates';
  byId('empty').hidden = Boolean(error || watches.length);
  let paid = 0n, gain = 0n, hasPaid = false;
  for (const { watch, cents } of entries) {
    if (watch.purchase == null || cents == null) continue;
    hasPaid = true;
    paid += BigInt(watch.purchase);
    gain += BigInt(cents) - BigInt(watch.purchase);
  }
  byId('paid-summary').hidden = !hasPaid;
  byId('paid-summary').textContent = 'Owner Purchase Price total ' + formatValue(paid) +
    ' · Gain/loss ' + (signedValue ? signedValue(gain) : '') + ' (current value minus Owner Purchase Price, only for watches with both)';
  byId('paid-summary').dataset.trend = gain === 0n ? '' : gain > 0n ? 'up' : 'down';
  const leaders = entries.filter(entry => entry.cents != null).sort(compareValue).slice(0, 4);
  byId('leaders').hidden = !leaders.length;
  byId('most-valuable').replaceChildren(...leaders.map(entry => ownedCard(entry, { deferPhoto: true })));
  const { binders, assign } = binderData();
  byId('home-binders').replaceChildren(...[{ name: 'All watches' }, ...binders].map(({ id, name }) => {
    const items = id ? entries.filter(({ watch }) => assign[watch.id] === id) : entries;
    const subtotal = items.reduce((sum, entry) => sum + BigInt(entry.cents ?? 0), 0n);
    const control = button('', () => id ? openView('binder', id, 'collection') : openCollectionView(), 'binder-card');
    control.append(make('strong', caption(name)), make('span', countLabel(items.length), 'label'),
      make('span', items.some(entry => entry.cents != null) ? formatValue(subtotal) : 'No value yet', 'watch-value'));
    return control;
  }));
  // Do not write a temporary purchase only total while the catalogue is loading.
  if (snapshot && !error && (prices || !watches.some(watch => watch.catalogue_id))) points = snapshot(total, watches.length);
  byId('value-chart').parentElement.hidden = byId('ranges').hidden = points.length < 2;
  refreshChart();
  renderOnboarding();
  refreshMilestones();
}

new MutationObserver(() => refreshMilestones()).observe(byId('wanted-watches'), { childList: true });
let milestonesModule, milestonesRequest;
function readWear() {
  try { return JSON.parse(localStorage.getItem('mrtictoctalk:vault-extras:v1') ?? '{}')?.wear ?? {}; }
  catch { return {}; }
}

function fastExactRecord(watch, catalogue) {
  if (!catalogue?.records || !watch?.catalogue_id || !exactRecord) return exactRecord?.(watch, catalogue) ?? null;
  const records = catalogue.records;
  if (!records.__byId) {
    Object.defineProperty(records, '__byId', { value: new Map(records.map(record => [record.id, record])), configurable: true });
  }
  const record = records.__byId.get(watch.catalogue_id);
  return exactRecord(watch, { records: record ? [record] : [] });
}
function refreshMilestones() {
  const root = byId('milestones');
  if (privateDataHidden()) { root.hidden = true; root.replaceChildren(); return; }
  if (!state || state.error) { root.hidden = true; return; }
  const wishlistItems = savedWishlist();
  if (!activeWatches().length && !wishlistItems.length) { root.hidden = true; return; }
  milestonesRequest ??= import('./milestones.js').then(module => (milestonesModule = module))
    .catch(error => { milestonesRequest = undefined; throw error; });
  milestonesRequest.then(module => {
    if (privateDataHidden()) { root.hidden = true; root.replaceChildren(); return; }
    if (state.error) { root.hidden = true; return; }
    const watches = activeWatches();
    const wishes = savedWishlist();
    if (!watches.length && !wishes.length) { root.hidden = true; return; }
    const matchedBrands = catalogue ? watches.map(watch => fastExactRecord(watch, catalogue)?.maker).filter(Boolean)
      : watches.filter(watch => watch.catalogue_id && watch.matched_by !== 'none').map(watch => watch.brand);
    module.renderMilestones(root, module.collectorBadges({
      watches, matchedBrands, wishlist: wishes,
      wristDays: module.wristDayCount(readWear(), watches.map(watch => watch.id)),
      backedUp: Boolean(verifiedBackupDate()) && !backupNeeded()
    }));
    root.hidden = false;
  }).catch(() => { root.hidden = true; });
}

// Collection Snapshot loads only when the collector owns a watch, never on an empty first visit.
let insightsModule, insightsRequest;
function refreshInsights() {
  if (privateDataHidden()) {
    for (const id of ['insights', 'collection-insights']) document.getElementById(id)?.replaceChildren();
    return;
  }
  const owned = state && !state.error ? activeWatches() : [];
  if (!owned.length) {
    insightsModule?.renderInsights([document.getElementById('insights'), document.getElementById('collection-insights')], []);
    return;
  }
  insightsRequest ??= import('./insights.js').then(module => (insightsModule = module))
    .catch(error => { insightsRequest = undefined; throw error; });
  insightsRequest.then(module => {
    if (privateDataHidden()) return;
    const watches = state.error ? [] : activeWatches();
    module.renderInsights([
      watches.length ? module.insightsRoot('insights', byId('milestones')) : document.getElementById('insights'),
      watches.length ? module.insightsRoot('collection-insights', byId('collection').querySelector('.collection-controls'), 'afterend')
        : document.getElementById('collection-insights')
    ], watches, { catalogue, prices });
  }).catch(() => {});
}


// Reuse collection card nodes across filter, search and sort changes.
// Detached cards stay cached, so a filter does not rebuild hundreds of photo cards.
const collectionCards = new Map();

function clearCollectionCardCache() {
  for (const cached of collectionCards.values()) cached.li.remove();
  collectionCards.clear();
  for (const item of collectionPhotoQueue) collectionPhotoQueued.delete(item.slot);
  collectionPhotoQueue.length = 0;
  clearTimeout(collectionPhotoPump);
  collectionPhotoPump = 0;
  pendingWristCards.length = 0;
  clearTimeout(wristPump);
  wristPump = 0;
  byId('watches')?.replaceChildren();
}

// While the Vault is locked (or after Permanent Erase) no saved watch name, count or value may stay in the DOM.
let privateDomCleared = false;
const privateDataHidden = () => privateDomCleared || isLocked();

function clearPrivateVaultDom() {
  privateDomCleared = true;
  clearCollectionCardCache();
  for (const id of ['most-valuable', 'wanted-watches', 'insights', 'collection-insights', 'milestones',
    'home-binders', 'brand-values', 'collection-progress', 'brand-sets', 'recent-watches', 'view-content',
    'chart-area', 'chart-line']) {
    byId(id)?.replaceChildren();
  }
  for (const id of ['count', 'coverage', 'value-change', 'paid-summary', 'share-text', 'chart-readout',
    'missing', 'pushed-title', 'value-watch']) {
    const node = byId(id);
    if (node) node.textContent = '';
  }
  byId('chart-area')?.removeAttribute('points');
  byId('chart-line')?.removeAttribute('points');
  const total = byId('total');
  if (total) { total.textContent = 'No value yet'; total.classList.add('no-value'); }
  for (const id of ['milestones', 'leaders', 'coverage', 'paid-summary', 'missing', 'collection-progress',
    'brand-sets', 'share-card', 'breakdown']) {
    const node = byId(id);
    if (node) node.hidden = true;
  }
  for (const id of ['brand-filter', 'binder-chips']) byId(id)?.replaceChildren();
  state = { watches: [] };
}

function collectionCardSignature(entry) {
  const { watch, cents, label } = entry;
  return [
    watch.brand ?? '', watch.model ?? '', watch.reference ?? '',
    cents ?? '', label ?? '',
    selecting ? '1' : '0', selection.has(watch.id) ? '1' : '0',
    photos?.thumb(watch.id) || ''
  ].join('\u0001');
}

function refreshCollectionWrist(li, watch) {
  if (!wrist) return;
  li.querySelector('.wear-badge')?.remove();
  li.querySelector('.worn-toggle')?.remove();
  wrist.decorateCard(li, watch);
}

function sameNodeOrder(list, nodes) {
  if (list.childElementCount !== nodes.length) return false;
  const children = list.children;
  for (let i = 0; i < nodes.length; i++) if (children[i] !== nodes[i]) return false;
  return true;
}

const pendingWristCards = [];
let wristPump = 0;
function pumpWristCards() {
  wristPump = 0;
  if (!wrist || privateDataHidden()) { pendingWristCards.length = 0; return; }
  if (isScrolling) { wristPump = setTimeout(pumpWristCards, 80); return; }
  const started = performance.now();
  let count = 0;
  while (pendingWristCards.length && (count < 8 || performance.now() - started < 5)) {
    const item = pendingWristCards.shift();
    if (item.cached.wristRev === wristRevision || !collectionCards.has(item.watch.id)) continue;
    refreshCollectionWrist(item.cached.li, item.watch);
    item.cached.wristRev = wristRevision;
    count++;
  }
  if (pendingWristCards.length) wristPump = setTimeout(pumpWristCards, 0);
}

function syncCollectionCards(list, visible) {
  const owned = new Set(state.watches.map(watch => watch.id));
  for (const [id, cached] of collectionCards) {
    if (!owned.has(id)) {
      cached.li.remove();
      collectionCards.delete(id);
    }
  }
  pendingWristCards.length = 0;
  let wristImmediate = 0;
  const reattachPhotos = [];
  const nodes = visible.map(entry => {
    const signature = collectionCardSignature(entry);
    let cached = collectionCards.get(entry.watch.id);
    if (!cached || cached.signature !== signature) {
      const li = ownedCard(entry, { selectable: true, deferPhoto: true });
      cached = { signature, wristRev: wrist ? wristRevision : -1, li, photoSlot: li.querySelector('.watch-photo') };
      collectionCards.set(entry.watch.id, cached);
    } else {
      if (cached.photoSlot && !collectionPhotoHydrated.has(cached.photoSlot)) {
        reattachPhotos.push({ slot: cached.photoSlot, watch: entry.watch });
      }
      if (wrist && cached.wristRev !== wristRevision) {
        if (visible.length <= 40 || wristImmediate < 16) {
          refreshCollectionWrist(cached.li, entry.watch);
          cached.wristRev = wristRevision;
          wristImmediate++;
        } else {
          pendingWristCards.push({ cached, watch: entry.watch });
        }
      }
    }
    return cached.li;
  });
  if (!sameNodeOrder(list, nodes)) list.replaceChildren(...nodes);
  for (const item of reattachPhotos) queueCollectionPhoto(item.slot, item.watch);
  if (pendingWristCards.length && !wristPump) wristPump = setTimeout(pumpWristCards, 0);
}

function renderCollection(entries = ownedEntries()) {
  const { binders } = binderData();
  const chips = byId('binder-chips');
  chips.replaceChildren(...binders.map(binder => button(caption(binder.name), () => openView('binder', binder.id))),
    button('+ New binder', () => openBinderEditor({ action: 'create' })));
  if (!state.error) chips.prepend(button('All watches', () => openCollectionView()));
  const search = byId('owned-query').value.trim().toLocaleLowerCase();
  const brand = byId('brand-filter');
  const currentBrand = brand.value;
  const brands = [...new Set(entries.map(({ watch }) => watch.brand).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  brand.replaceChildren(new Option('All brands', ''), ...brands.map(name => new Option(caption(name), name)));
  if (brands.includes(currentBrand)) brand.value = currentBrand;
  const sort = byId('watch-sort').value;
  const sorters = {
    high: compareValue, low: (a, b) => (a.cents ?? Infinity) - (b.cents ?? Infinity),
    brand: (a, b) => watchName(a.watch).localeCompare(watchName(b.watch)),
    date: (a, b) => b.watch.purchase_date.localeCompare(a.watch.purchase_date)
  };
  const archivedChip = byId('show-archived');
  if (archivedChip) {
    const archivedCount = archivedWatches().length;
    if (!archivedCount) showArchived = false;
    archivedChip.hidden = !archivedCount && !showArchived;
    archivedChip.textContent = 'Archived (' + archivedCount + ')';
    archivedChip.setAttribute('aria-pressed', String(showArchived));
  }
  if (showArchived) entries = archivedEntries();
  const visible = entries.filter(({ watch, cents }) =>
    (!brand.value || watch.brand === brand.value) && (!unvalued || cents == null) &&
    [watch.brand, watch.model, watch.reference].join(' ').toLocaleLowerCase().includes(search));
  if (sorters[sort]) visible.sort(sorters[sort]);
  const worn = wrist?.sortOwned(visible, sort, watchName);
  if (worn) visible.splice(0, visible.length, ...worn);
  const list = byId('watches');
  const focusId = list.contains(document.activeElement) ? document.activeElement.dataset.watch : null;
  list.classList.toggle('compact', layout === 'list');
  syncCollectionCards(list, visible);
  if (focusId) list.querySelector('[data-watch="' + focusId + '"]')?.focus({ preventScroll: true });
  message(byId('collection-empty'), !state.error && !visible.length
    ? showArchived ? (archivedWatches().length ? 'No archived watches match these filters.' : 'No archived watches. Archive a sold, traded or gifted watch from its details to keep its record here.')
    : state.watches.length ? (activeWatches().length ? 'No watches match these filters.' : 'Every saved watch is archived. Open Archived to see them.') : 'Your collection starts here.' : '');
  byId('unvalued').setAttribute('aria-pressed', String(unvalued));
  byId('select-watches').setAttribute('aria-pressed', String(selecting));
  byId('select-watches').textContent = selecting ? 'Done' : 'Select';
  byId('compare').disabled = !selectedVariants().length;
  byId('compare-help').hidden = !byId('compare').disabled;
  byId('start-compare').hidden = selecting;
  byId('selection-actions').hidden = !selecting;
  byId('selected-count').textContent = selection.size + ' selected';
  byId('move-selected').disabled = byId('delete-selected').disabled = !selection.size;
  byId('layout-toggle').textContent = layout === 'grid' ? 'List view' : 'Grid view';
  byId('layout-setting').value = layout;
}

function render() {
  if (privateDataHidden()) return;
  const watches = activeWatches();
  if (state.watches.length && !wrist) { if (watches.length > 40) afterPaint(loadWrist); else loadWrist(); }
  wrist?.refreshWear();
  const totals = collectionValue(watches, prices);
  const entries = ownedEntries(totals);
  wrist ? wrist.renderWristHome(state.error ? [] : watches) : (byId('brand-sets').hidden = true);
  if (catalogue && toolsReady()) {
    progress = completion(catalogue, watches);
    const root = byId('collection-progress');
    root.hidden = !watches.length || !!state.error;
    if (!root.hidden) root.replaceChildren(meter('Catalogue owned', progress.ids.size, catalogue.index.count));
    for (const tile of byId('brand-tiles').children) {
      tile.replaceChildren(brandMeter(tile.dataset.brand));
    }
    showBrandProgress();
    updateBadges();
  }
  renderSummary(watches);
  renderHome(entries, totals);
  renderVaultStatus(watches);
  renderValueCategories(watches);
  refreshAddButtons();
  renderCollection(entries);
  refreshInsights();
  if (view && !photoBusy) renderView();
  if (tab === 'add' && !view && addForm.hidden) refreshBrowse();
  byId('backup-reminder').hidden = !((state.watches.length > 0 || hasWishlist()) && (backupNeeded() || Boolean(needsBackup && needsBackup({ ...state, backed_up_on: verifiedBackupDate() }))));
  refreshBackupControls();
}

function refreshBackupControls() {
  const disabled = !backup || backup.busy();
  byId('export-json').disabled = byId('export-csv').disabled = disabled || Boolean(state.error);
  byId('export-wishlist').disabled = byId('backup-file').disabled = byId('import-backup').disabled = disabled;
}

function warmCollection() {
  if (!photos && state.watches.length) latestPhotos().catch(() => {});
  if (!catalogue || !photoData) preloadCatalogue().then(() => { render(); wishlist.reload(); }).catch(() => {});
}

function reloadCollection() {
  if (isLocked()) return;
  if (!storeReady()) {
    if (!hasStoredCollection() && !isLocked()) {
      state = { watches: [], conflicts: [], error: null };
      render();
      if (hasWishlist() || tab === 'wishlist') {
        loadCatalogueTools().then(() => wishlist.load()).catch(() => {});
      }
      return;
    }
    Promise.all([ensureStore(), ensurePortfolio()]).then(() => reloadCollection())
      .catch(() => status('Some vault tools could not be loaded. Reload to try again.'));
    return;
  }
  if (!toolsReady() || !portfolioReady()) {
    try { state = db.load(); } catch (error) { state = { error: error.message, watches: [] }; }
    if (!state.watches.length) render();
    if (state.watches.length || state.error || hasWishlist() || tab === 'add' || tab === 'wishlist') {
      Promise.all([loadCatalogueTools(), ensurePortfolio()]).then(() => {
        if (hasWishlist() || tab === 'wishlist') wishlist.load();
        reloadCollection();
      }).catch(() => status('Some vault tools could not be loaded. Reload to try again.'));
    } else if (hasWishlist() || tab === 'wishlist') wishlist.load();
    return;
  }
  try { state = db.load(); }
  catch (error) { state = { error: error.message, watches: [] }; }
  render();
  const note = collectionNotice({ ...state, conflicts: [] });
  if (note) status(note);
  refreshOwnershipNotice(state.conflicts);
  if (state.watches.length || byId('wanted-watches').childElementCount || hasWishlist() || tab === 'add') {
    afterLoadAndIdle(warmCollection);
  }
}

async function refreshOwnershipNotice(conflicts) {
  const notice = byId('ownership-notice');
  if (!conflicts?.length) {
    currentConflict = undefined;
    notice.hidden = true;
    return;
  }
  const text = JSON.stringify(conflicts.map(pair => JSON.stringify(pair)).sort());
  let fingerprint = text;
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch { /* An insecure context can dismiss for this session. */ }
  if (state.conflicts !== conflicts) return;
  currentConflict = fingerprint;
  notice.hidden = fingerprint === dismissedConflict;
}

byId('dismiss-ownership').addEventListener('click', () => {
  dismissedConflict = currentConflict;
  byId('ownership-notice').hidden = true;
  byId('collection-title').focus();
  if (/^[0-9a-f]{64}$/.test(dismissedConflict ?? '')) {
    try { localStorage.setItem(ownershipKey, dismissedConflict); } catch { /* Keep the session dismissal. */ }
  }
});

async function latestPhotos() {
  if (!photoRefresh) {
    photoRefresh = (async () => {
      const { openPhotoStore } = await import('../assets/js/vault-photos.js');
      const next = trackPhotoStore(openPhotoStore());
      await next.init();
      const previous = photos;
      photos = next;
      try { render(); } catch { /* Display errors must not fail photo reads or roll back a saved import. */ }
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

function confirmWatchDeletion(active) {
  valueForm.hidden = active;
  deleteForm.hidden = !active;
  byId('value-title').textContent = active ? 'Delete this watch?' : 'Edit watch';
  message(byId('value-error'));
}

function openValue(watch, quick = false) {
  editing = { watch, revision: state.revision, quick };
  valueForm.reset();
  byId('quick-edit-fields').hidden = !quick;
  if (quick) fillBinders(valueForm.elements.binder, binderData().assign[watch.id]);
  byId('value-watch').textContent = watchName(watch);
  for (const field of ['brand', 'model', 'reference', 'notes']) valueForm.elements[field].value = watch[field];
  valueForm.elements.date.value = watch.purchase_date;
  valueForm.elements.purchase.value = moneyInput(watch.purchase);
  valueForm.elements.estimate.value = moneyInput(watch.estimate);
  confirmWatchDeletion(false);
  showDialog(valueDialog, valueForm, () => savingWatch);
}

async function commitWatch(change, deleting = false) {
  if (savingWatch) return;
  const controls = valueDialog.querySelectorAll('button, input, textarea, select');
  savingWatch = true;
  controls.forEach(control => { control.disabled = true; });
  try {
    const { watch, revision, quick } = editing;
    const file = !deleting && quick && valueForm.elements.photo.files[0];
    const prepared = file ? await preparePhoto(file) : null;
    state = await change(watch, revision);
    let notice = deleting ? deletionNotice(1, await cleanDeletedWatch(watch.id)) : 'Watch updated.';
    if (quick && !deleting) {
      try {
        assignWatches([watch.id], valueForm.elements.binder.value);
        if (prepared) await (await latestPhotos()).set(watch.id, prepared);
      } catch { notice = 'Watch updated. Check its binder and photo in watch details.'; }
    }
    closeDialog();
    render();
    refreshOwnershipNotice(state.conflicts);
    if (deleting && view?.type === 'watch') history.back();
    else if (view) byId('pushed-title').focus();
    else byId('collection-title').focus();
    status(notice);
  } catch (error) {
    reloadCollection();
    message(byId('value-error'), error.message);
  } finally {
    savingWatch = false;
    controls.forEach(control => { control.disabled = false; });
  }
}

async function cleanDeletedWatch(id) {
  let complete = true;
  selection.delete(id);
  try {
    const prefs = readLocal(PREFS, {});
    if (prefs.archived?.[id] || prefs.archive_status_history?.[id]) {
      clearLegacyDecision(prefs, id);
      delete prefs.archived?.[id];
      delete prefs.archive_status_history?.[id];
      localStorage.setItem(PREFS, JSON.stringify(prefs));
    }
  } catch { complete = false; }
  try { saveBinders(binderData()); }
  catch { complete = false; }
  try {
    const { openExtras } = await import('../assets/js/vault-wear-log.js');
    const extras = openExtras();
    const data = extras.load();
    const days = Object.keys(data.wear).filter(day => data.wear[day].includes(id));
    if (Object.hasOwn(data.serials, id) || days.length) {
      delete data.serials[id];
      for (const day of days) {
        data.wear[day] = data.wear[day].filter(watchId => watchId !== id);
        if (!data.wear[day].length) delete data.wear[day];
      }
      extras.save(data);
    }
  } catch { complete = false; }
  try { await (await latestPhotos()).remove(id); }
  catch { complete = false; }
  return complete;
}

function deletionNotice(count, complete) {
  return (count === 1 ? 'Watch' : countLabel(count)) + ' deleted.' +
    (complete ? '' : ' Some linked data could not be cleared.');
}

byId('cancel-value').addEventListener('click', requestClose);
byId('delete-watch').addEventListener('click', () => {
  confirmWatchDeletion(true);
  byId('keep-watch').focus();
});
byId('keep-watch').addEventListener('click', () => {
  confirmWatchDeletion(false);
  byId('delete-watch').focus();
});
valueForm.addEventListener('submit', event => {
  event.preventDefault();
  const fields = valueForm.elements;
  commitWatch((watch, revision) => {
    const valuation = dollarsToCents(fields.estimate.value);
    const model = fields.model.value.trim();
    if (!model && watch.model) throw Error('Enter the model or name of the watch.');
    const updated = vaultEdit({
      brand: fields.brand.value.trim(), model, reference: fields.reference.value.trim(),
      purchase: dollarsToCents(fields.purchase.value), purchaseDate: fields.date.value, valuation, notes: fields.notes.value,
      estimateDate: valuation === watch.estimate ? watch.vault?.estimateDate : valuation == null ? '' : today()
    }, watch);
    clearPhotoAfterIdentityEdit(updated, watch);
    return db.update(updated, revision);
  });
});
deleteForm.addEventListener('submit', event => {
  event.preventDefault();
  commitWatch((watch, revision) => db.remove(watch.id, revision), true);
});

async function appendResults() {
  const page = results.slice(shown, shown + pageSize);
  const source = resultsCatalogue();
  const pending = source?.compact && page.some(record => record.compact);
  const first = renderResultRows(page);
  if (pending) {
    // Show compact matches right away and let them paint before hydrating brand shards for this page.
    const request = searchRequest;
    afterPaint(() => {
      if (request !== searchRequest) return;
      source.hydrateRecords(page).then(() => {
        if (request !== searchRequest || !page.every(record => byId('results').querySelector('[data-record="' + CSS.escape(record.id) + '"]'))) return;
        if (!prices && priceIndex && observationsData && catalogue) prices = priceIndex(catalogue.records, observationsData);
        const list = byId('results');
        const fresh = renderResultRows(page, true);
        const anchor = list.querySelector('[data-record="' + CSS.escape(page[0].id) + '"]');
        const olds = page.map(record => list.querySelector('[data-record="' + CSS.escape(record.id) + '"]')).filter(Boolean);
        if (anchor) anchor.before(...fresh);
        olds.forEach(row => row.remove());
        updateBadges();
        refreshAddButtons();
      }).catch(() => {});
    });
  }
  shown += page.length;
  byId('more-results').hidden = shown >= results.length;
  return first;
}

function renderResultRows(page, rerender = false) {
  const rows = page.map(record => resultsCatalogue()?.byId?.get(record.id) ?? record).map(record => {
    const row = make('li', undefined, 'card search-card');
    const item = itemOf ? itemOf(record, photoData) : {
      brand: record.maker, model: record.model, reference: record.reference, catalogue_id: record.id
    };
    const name = watchName(item);
    const pick = button('', () => openPreviewHydrated(record), 'tile-main');
    const copy = make('span', undefined, 'tile-copy');
    copy.append(make('strong', name), make('span', caption(record.reference), 'reference'));
    const details = [record.case_size_mm && record.case_size_mm + ' mm', record.dial, record.metal, record.bracelet?.split(',')[0]].filter(Boolean).map(caption).join(' · ');
    if (details) copy.append(make('span', details, 'reference'));
    if (referenceKey(record.product_code) !== referenceKey(record.reference)) {
      copy.append(make('span', caption(record.product_code), 'reference'));
    }
    const priceEntry = prices?.forRecord?.(record);
    const price = priceEntry?.value;
    if (price) copy.append(make('span', formatValue(price.cents) + ' · ' + searchPriceLabel(price, priceEntry), 'watch-value'));
    const photoSlot = make('figure', undefined, 'watch-photo');
    const photoImg = make('img');
    photoImg.width = photoImg.height = 160;
    photoImg.loading = 'lazy';
    photoImg.decoding = 'async';
    photoImg.alt = '';
    photoSlot.append(photoImg);
    pick.append(photoSlot, copy);
    pendingResultPhotos.push({ slot: photoSlot, record });
    const quick = button('Add', () => quickAddHydrated(record, item, destination, quick), 'quick-add');
    quick.dataset.variant = record.id;
    quick.dataset.name = name + ' ' + record.product_code;
    row.dataset.record = record.id;
    copy.append(make('span', 'Owned', 'owned-badge'));
    row.append(pick, quick);
    return row;
  });
  if (!rerender) byId('results').append(...rows);
  scheduleResultPhotos();
  updateBadges();
  refreshAddButtons();
  return rerender ? rows : rows[0]?.querySelector('button');
}

function updateBadges() {
  for (const row of byId('results').children) {
    row.querySelector('.owned-badge').hidden = !progress.ids.has(row.dataset.record);
  }
}

function familyProgress(record) {
  if (!meter || !progress) return make('span', undefined, 'completion');
  const family = (resultsCatalogue()?.records ?? []).filter(item =>
    item.maker === record.maker && item.collection === record.collection);
  const count = family.filter(item => progress.ids.has(item.id)).length;
  return meter(record.collection, count, family.length);
}

function brandMeter(name) {
  const brand = catalogue.index.brands.find(entry => entry.name === name);
  return meter(name, progress.brands.get(name) || 0, brand.count);
}

function showBrandProgress() {
  const root = byId('brand-progress');
  root.replaceChildren();
  // Facet filters load after the saved collection can render, so filters may still be undefined here.
  if (filters?.brand) root.append(brandMeter(filters.brand));
}

// Visible, accessible catalogue loading state with a Retry button, so a slow connection never shows a blank result list.
const catalogueLoading = make('span', undefined, 'catalogue-loading');
const catalogueSpinner = make('span', undefined, 'catalogue-spinner');
catalogueSpinner.setAttribute('aria-hidden', 'true');
catalogueLoading.append(catalogueSpinner, 'Loading watch catalogue…');
const catalogueRetry = button('Retry', () => {
  catalogueRetry.hidden = true;
  preloadCatalogue().then(() => {
    refreshBrowse();
    if (query.value.trim() || filters?.active) search({ immediate: true });
  }).catch(() => {});
}, 'secondary catalogue-retry');
catalogueRetry.hidden = true;
byId('search-status').after(catalogueRetry);

function showCatalogueLoading() {
  const node = byId('search-status');
  catalogueRetry.hidden = true;
  node.replaceChildren(catalogueLoading);
  node.hidden = false;
  byId('results').setAttribute('aria-busy', 'true');
}

function showCatalogueError() {
  const node = byId('search-status');
  byId('results').setAttribute('aria-busy', 'false');
  node.textContent = 'The watch catalogue could not be loaded. Check your connection and try again. You can still add a watch manually.';
  node.hidden = false;
  catalogueRetry.hidden = false;
}

function clearCatalogueBusy() {
  byId('results').setAttribute('aria-busy', 'false');
  catalogueRetry.hidden = true;
}

function startSearchPrefetch() {
  const fetchJsonQuick = (url, timeout = 15000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    return fetch(url, { credentials: 'same-origin', signal: controller.signal }).then(async response => {
      if (response.status === 404) return { missing: true };
      if (!response.ok) throw Error('Catalogue request failed (' + response.status + ')');
      return { data: await response.json() };
    }).finally(() => clearTimeout(timer));
  };
  const prefetch = {
    searchIndex: fetchJsonQuick('/watch-search/data/search-index.json'),
    nicknames: fetch('/watch-search/lookup/nicknames.json', { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : []).then(d => Array.isArray(d) ? d : []).catch(() => [])
  };
  // Mark a failed prefetch as handled so it never logs an unhandled rejection; loaders still see the failure.
  prefetch.searchIndex.catch(() => {});
  return prefetch;
}

// Split search index (router plus per-brand search shards) for a fast cold first search.
// Only public Find a Watch queries use it. Saved Collection and Wishlist views keep loading the full
// search-index.json through preloadCatalogue() and never request a search shard.
let splitSearch, splitSearchModule, splitView, splitNicknames;
function splitNicknamesPromise() {
  splitNicknames ??= fetch('/watch-search/lookup/nicknames.json', { credentials: 'same-origin' })
    .then(response => response.ok ? response.json() : []).then(data => Array.isArray(data) ? data : []).catch(() => []);
  return splitNicknames;
}
function getSplitSearch() {
  if (!splitSearchModule && window.__vaultBoot?.splitSearch) {
    splitSearch = window.__vaultBoot.splitSearch;
    splitSearchModule = Promise.resolve(splitSearch);
    return splitSearchModule;
  }
  splitSearchModule ??= import('./split-search.mjs').then(module => {
    splitSearch = module.createSplitSearch({ nicknamesPromise: splitNicknamesPromise() });
    return splitSearch;
  }).catch(() => { splitSearchModule = undefined; return null; });
  return splitSearchModule;
}
// The catalogue that produced the search results on screen: the full catalogue once it is loaded,
// otherwise the split shard view that answered the cold query.
const resultsCatalogue = () => catalogue ?? splitView;

// Preloads ONLY watch-search/data/search-router.json for a cold Find a Watch visit. Never fetches search-index.json.
function preloadSearchRouter() {
  if (catalogue) return;
  getSplitSearch().then(split => split?.preloadRouter().catch(() => {})).catch(() => {});
}

// Cold Add tab left empty: once the collector has paused without typing, load the full index in the background so
// Browse brands and filters appear. Any typing cancels this, so it never competes with a cold first search.
let coldWarmTimer = 0;
let coldFallbackTimer = 0;
let fullWarmTimer = 0;
function scheduleFullIndexWarm() {
  clearTimeout(fullWarmTimer);
  fullWarmTimer = window.setTimeout(() => {
    if (!catalogue) preloadCatalogue({ silent: true }).catch(() => {});
  }, 1500);
}
function deferColdFullIndex(request) {
  clearTimeout(coldFallbackTimer);
  coldFallbackTimer = window.setTimeout(() => {
    if (request !== searchRequest || catalogue || !query.value.trim()) return;
    preloadCatalogue().then(() => {
      if (request === searchRequest && query.value.trim()) search({ immediate: true });
    }).catch(() => { if (request === searchRequest) showCatalogueError(); });
  }, 1500);
}
query.addEventListener('blur', () => {
  if (catalogue || catalogueRequest || query.value.trim().length < 1 || !coldFallbackTimer) return;
  clearTimeout(coldFallbackTimer);
  coldFallbackTimer = 0;
  const request = searchRequest;
  preloadCatalogue().then(() => {
    if (request === searchRequest && query.value.trim()) search({ immediate: true });
  }).catch(() => {});
});
function scheduleColdCatalogueWarm() {
  clearTimeout(coldWarmTimer);
  coldWarmTimer = window.setTimeout(() => {
    if (catalogue || catalogueRequest || query.value.trim() || tab !== 'add') return;
    preloadCatalogue({ silent: true }).then(refreshBrowse).catch(() => {});
  }, 8000);
}

let earlySearchPrefetch;
function getSearchPrefetch() {
  earlySearchPrefetch ??= startSearchPrefetch();
  return earlySearchPrefetch;
}

async function loadSearchData() {
  // Reuse any boot-time prefetch (or start immediately in parallel with the module import)
  // so slow-4G first search does not wait for a JS import waterfall before fetching the index.
  const preloaded = getSearchPrefetch();
  let module;
  try { module = await import('./catalogue-search.mjs'); }
  catch { return import('../watch-search/search-box.js').then(search => search.searchCatalogue()); }
  return module.loadSearchCatalogue({ preloaded });
}

// Redraws the search results currently on screen so verified prices and catalogue photos appear once
// observations.json and the photo data have loaded. Rows are matched by record id, so a newer query is untouched.
function refreshVisibleResultPrices() {
  const list = byId('results');
  if (!catalogue || !list.childElementCount || !results.length) return;
  const ids = [...list.children].map(row => row.dataset.record);
  const page = ids.map(id => results.find(record => record.id === id) ?? resultsCatalogue()?.byId?.get(id)).filter(Boolean);
  if (page.length !== ids.length) return;
  const olds = [...list.children];
  const fresh = renderResultRows(page, true);
  olds[0].before(...fresh);
  olds.forEach(row => row.remove());
  updateBadges();
  refreshAddButtons();
}

function preloadCatalogueExtras() {
  catalogueExtrasRequest ??= Promise.all([
    loadCatalogueTools().then(() => loadPhotos().catch(() => undefined)),
    fetch('./observations.json', { credentials: 'omit' }).then(response => {
      if (!response.ok) throw Error('Prices unavailable');
      return response.json();
    }).catch(() => [])
  ]).then(([images, observations]) => {
    photoData = images;
    if (images && loadAllPhotoShards) {
      const startPhotoShards = () => {
        if (photoShardLoadStarted) return;
        photoShardLoadStarted = true;
        loadAllPhotoShards(images).then(() => { allPhotoShardsReady = true; if (typeof kickCollectionPhotos === 'function') kickCollectionPhotos(); }).catch(() => { allPhotoShardsReady = true; if (typeof kickCollectionPhotos === 'function') kickCollectionPhotos(); });
      };
      window.setTimeout(startPhotoShards, 120000);
      window.addEventListener('click', event => {
        if (event.target.closest?.('[data-open="collection"], #watches')) startPhotoShards();
      }, true);
    } else { allPhotoShardsReady = true; if (typeof kickCollectionPhotos === 'function') kickCollectionPhotos(); }
    observationsData = observations;
    if (catalogue) {
      // Collection cards use the saved watch record and the compact search index.
      // Full brand shards load only when a watch detail or full specs are opened.
      prices = priceIndex(catalogue.records, observations);
      progress = completion(catalogue, state.watches);
      if (!filters) {
        filters = setupFilters(byId('facets'), byId('reset-facets'), catalogue.records, () => {
          showBrandProgress();
          search({ immediate: true });
        });
      }
      const redrawAfterExtras = () => {
        if (!catalogue) return;
        // Prices and catalogue photos arrive after preloadCatalogue() resolves, so redraw the saved collection,
        // the Wishlist and any visible search results now. A locked or erased Vault never renders private data.
        if (!privateDataHidden()) {
          render();
          wishlist.reload();
          refreshVisibleResultPrices();
        }
        refreshBrowse();
        updateBadges();
        scheduleResultPhotos();
      };
      // Saved collection and Wishlist prices come from the saved watch fields and the compact index.
      // Do not fetch brand shards here: that would reveal which brands the collector owns.
      redrawAfterExtras();
      // Warm flat model/brand text index in idle time so the first model-only query (e.g. "Submariner") stays <50ms.
      const warmFlat = () => { try { catalogue?.lookup?.ensureFlat?.(); } catch {} };
      if (window.requestIdleCallback) window.requestIdleCallback(warmFlat, { timeout: 1500 });
      else window.setTimeout(warmFlat, 100);
    }
  }).catch(error => { catalogueExtrasRequest = undefined; throw error; });
  return catalogueExtrasRequest;
}

function preloadCatalogue({ silent = false } = {}) {
  if (!catalogue && !silent) showCatalogueLoading();
  catalogueRequest ??= loadSearchData().then(data => {
    catalogue = data;
    clearCatalogueBusy();
    if (byId('search-status').contains(catalogueLoading)) message(byId('search-status'));
    // Load photos, verified prices and facet filters after the first search can input, render and paint.
    afterPaint(() => { window.setTimeout(() => { preloadCatalogueExtras().catch(() => {}); }, 180); });
    // Nicknames load without blocking the catalogue. If they arrive after the user already searched a nickname
    // (for example "Pepsi"), re-run that search so the nickname matches appear without a reload.
    catalogue.nicknamesReady?.then(list => {
      if (!Array.isArray(list) || !list.length || catalogue !== data) return;
      if (query.value.trim() && !privateDataHidden()) search({ immediate: true });
    }).catch(() => {});
  })
    .catch(error => { catalogueRequest = undefined; earlySearchPrefetch = undefined; if (!silent) showCatalogueError(); throw error; });
  return catalogueRequest;
}

function savedWishlistSafe() {
  try { return typeof savedWishlist === 'function' ? savedWishlist() : []; } catch { return []; }
}

// Full verified record for a compact search result (single brand shard, cached in memory).
async function fullRecord(record) {
  const source = catalogue ?? (splitView?.byId?.has(record?.id) ? splitView : null);
  if (!record?.compact || !source?.hydrate) return record;
  try {
    return await source.hydrate(record);
  } catch {
    // Offline, or the brand shard is not cached: keep the compact search-index record.
    return record;
  }
}

function refreshBrowse() {
  const browse = byId('browse');
  browse.hidden = Boolean(query.value.trim()) || !catalogue || Boolean(filters?.active);
  if (browse.hidden) return;
  if (!byId('brand-tiles').childElementCount && filters) {
    byId('brand-tiles').replaceChildren(...catalogue.index.brands.map(({ name }) => {
      const tile = button('', () => { filters.chooseBrand(name); query.focus(); }, 'brand-tile');
      tile.dataset.brand = name;
      tile.append(brandMeter(name));
      return tile;
    }));
  }
  const recent = ownedEntries().slice(0, 3);
  byId('recent-adds').hidden = !recent.length || destination === 'wishlist';
  byId('recent-watches').replaceChildren(...recent.map(entry => ownedCard(entry, { deferPhoto: true })));
}

const destinations = document.querySelectorAll('[data-save]');
for (const control of destinations) {
  control.addEventListener('click', () => {
    history.replaceState({ ...history.state, vaultAddDestination: control.dataset.save }, '');
    setAddDestination(control.dataset.save);
  });
}

function setAddDestination(target) {
  if (destination === target) return;
  destination = target;
  for (const control of destinations) control.setAttribute('aria-pressed', String(control.dataset.save === target));
  closeAdd({ focus: false });
  search({ immediate: true });
  byId('confirmation').textContent = 'Enter watch details';
  byId('add-title').textContent = target === 'wishlist' ? 'Add to Wishlist' : 'Add a watch';
  byId('add-destination').textContent = target === 'wishlist' ? 'Search the catalogue for your wishlist' : '';
  byId('manual').textContent = target === 'wishlist' ? 'Add to Wishlist manually' : 'Add a watch manually';
}

function startAdd(target) {
  navigateTab('add', target);
  // Cold visit: opening Add / Find a Watch preloads only the small split search router (about 26 KB gzip).
  // The full 251.8 KB search-index.json waits until the first split results have painted, or until the
  // collector pauses on the empty Add tab, uses Browse or filters, or a query needs the full index.
  if (!catalogue) {
    preloadSearchRouter();
    scheduleColdCatalogueWarm();
    return;
  }
  refreshBrowse();
}

const pendingAdds = new Set();
const recentWishes = new Set();

function refreshAddButtons() {
  const owned = new Set(state.watches.map(watch => watch.catalogue_id));
  for (const control of byId('results').querySelectorAll('.quick-add')) {
    const id = control.dataset.variant;
    const added = destination === 'wishlist' ? recentWishes.has(id) : owned.has(id);
    control.textContent = added ? '✓' : 'Add';
    control.classList.toggle('added', added);
    control.setAttribute('aria-label', (added ? 'Add another ' : 'Add ') + control.dataset.name);
  }
}

function snackbar(text, undo, details) {
  const row = make('div', undefined, 'snackbar');
  const label = make('p', text);
  label.setAttribute('role', 'status');
  row.append(label);
  const undoButton = button('Undo', async () => {
    undoButton.disabled = true;
    try { await undo(); row.remove(); status('Add undone.'); }
    catch (error) { label.textContent = error.message; undoButton.disabled = false; }
  }, 'text-button');
  row.append(undoButton, button('Add details', () => { row.remove(); details(); }, 'text-button'));
  byId('snackbars').replaceChildren(row);
  let timer = setTimeout(() => row.remove(), 5500);
  row.addEventListener('focusin', () => clearTimeout(timer));
  row.addEventListener('focusout', event => {
    if (!row.contains(event.relatedTarget)) timer = setTimeout(() => row.remove(), 5500);
  });
}

async function quickAdd(item, target, control, fromPreview = false) {
  const key = target + ':' + item.catalogue_id;
  if (pendingAdds.has(key) || fromPreview && activeDialog?.busy()) return;
  pendingAdds.add(key);
  control.disabled = true;
  try {
    let watch;
    if (target === 'wishlist') {
      watch = await wishlist.quickAdd(item);
    } else {
      await Promise.all([ensureStore(), ensurePortfolio()]);
      const current = db.load();
      if (current.error) throw Error(current.error);
      const reference = referenceKey(item.reference);
      if (current.watches.some(saved => saved.catalogue_id ? saved.catalogue_id === item.catalogue_id :
        reference && saved.brand === item.brand && referenceKey(saved.reference) === reference) &&
        !window.confirm('Already in your collection. Add another?')) return;
      state = await db.add(item, current.revision);
      watch = state.watches.at(-1);
      render();
    }
    if (fromPreview && activeDialog?.dialog === byId('preview-dialog')) closeDialog();
    if (target === 'wishlist') {
      recentWishes.add(item.catalogue_id);
      refreshAddButtons();
      setTimeout(() => { recentWishes.delete(item.catalogue_id); refreshAddButtons(); }, 5500);
    }
    snackbar(target === 'wishlist' ? 'Added to Wishlist' : 'Added', async () => {
      if (target === 'wishlist') await wishlist.remove(watch);
      else {
        const current = db.load();
        const saved = current.watches.find(entry => entry.id === watch.id);
        if (JSON.stringify(saved) !== JSON.stringify(watch)) throw Error('This watch changed after it was added.');
        state = await db.remove(watch.id, current.revision);
        await cleanDeletedWatch(watch.id);
        render();
      }
      if (target === 'wishlist') recentWishes.delete(item.catalogue_id);
      refreshAddButtons();
    }, () => {
      if (target === 'wishlist') wishlist.open(watch);
      else {
        const saved = state.watches.find(entry => entry.id === watch.id);
        if (!saved) { status('This watch is no longer in your collection.'); return; }
        openView('watch', watch.id);
        openValue(saved, true);
      }
    });
  } catch (error) {
    if (fromPreview) message(byId('preview-error'), error.message);
    else message(byId('search-status'), error.message);
  } finally {
    pendingAdds.delete(key);
    control.disabled = false;
  }
}

function marketPanel(summary, watch = {}) {
  const panel = make('div', undefined, 'surface price-card');
  // Safe DOM rendering only: every figure carries its valuation category, observation date and source.
  panel.append(renderPricePanel(summary, 'h2', watch ?? {}));
  if (!summary) panel.append(make('p', 'We only show prices that match this exact variant. Similar watches may have different prices.', 'label'));
  return panel;
}

function specificationFields(record, watch = {}) {
  const specs = watch.specs ?? {};
  return {
    Collection: caption(record?.collection ?? watch.collection),
    'Maker code': record?.product_code,
    'Case size': record?.case_size_mm ? record.case_size_mm + ' mm' : specs.size,
    Dial: caption(record?.dial || specs.dial),
    Bezel: caption(record?.bezel || specs.bezel),
    'Bracelet / strap': caption(record?.bracelet || specs.bracelet),
    Metal: caption(record?.metal || specs.metal)
  };
}

function renderSpecs(root, record, watch) {
  const list = make('dl', undefined, 'facts');
  addFacts(list, specificationFields(record, watch));
  if (list.childElementCount) root.append(make('h2', 'Specifications'), list);
}

async function openPreviewHydrated(record) {
  try {
    const extras = preloadCatalogueExtras().catch(() => {});
    const full = await fullRecord(record);
    await extras;
    openPreview(full);
  } catch {
    message(byId('search-status'), 'Watch details could not be loaded. Check your connection and try again.');
    catalogueRetry.hidden = false;
  }
}

async function quickAddHydrated(record, item, target, control, fromPreview = false) {
  try {
    const extras = preloadCatalogueExtras().catch(() => {});
    const full = await fullRecord(record);
    await extras;
    await quickAdd(itemOf ? itemOf(full, photoData) : item, target, control, fromPreview);
  } catch {
    message(byId('search-status'), 'Watch details could not be loaded. Check your connection and try again.');
    catalogueRetry.hidden = false;
  }
}

function openPreview(record) {
  const root = byId('preview-content');
  const item = itemOf(record, photoData);
  byId('preview-title').textContent = watchName(item);
  const hero = photoOf(record, { large: true, owner: false, credit: true, privateView: false });
  hero.classList.add('detail-photo');
  root.replaceChildren(hero, make('p', caption(item.reference), 'reference'));
  const actions = make('div', undefined, 'actions');
  const add = button('Add to Collection', () => quickAddHydrated(record, item, 'collection', add, true), 'primary');
  const want = button('Add to Wishlist', () => quickAddHydrated(record, item, 'wishlist', want, true), 'secondary');
  actions.append(add, want);
  const error = make('p');
  error.id = 'preview-error';
  error.setAttribute('role', 'alert');
  error.hidden = true;
  root.append(actions, error, marketPanel(prices?.forRecord?.(record), record), shoppingLink(item));
  root.append(familyProgress(record));
  renderSpecs(root, record);
  showDialog(byId('preview-dialog'), undefined, () => add.disabled || want.disabled);
}

function renderMatch(match, text) {
  // A brand search starts with one result from each family.
  const families = new Set();
  const first = [], rest = [];
  for (const watch of match.watches) {
    if (text.length === 1 && ![watch.maker, watch.model, watch.reference].some(value =>
      value?.toLowerCase().startsWith(text.toLowerCase()))) continue;
    if (filters && !filters.matches(watch)) continue;
    if (!match.brandOnly || !families.has(watch.collection)) first.push(watch);
    else rest.push(watch);
    families.add(watch.collection);
  }
  results = first.concat(rest);
  shown = 0;
  const statusText = match.nickname?.statusText && (!filters?.active || !results.length)
    ? match.nickname.statusText
    : results.length ? results.length + (results.length === 1 ? ' match' : ' matches') +
      (match.nickname?.relatedText ? '. ' + match.nickname.relatedText : '')
    : 'No matches. Try another search or add your watch manually.';
  message(byId('search-status'), statusText);
}

function search({ immediate = false } = {}) {
  clearTimeout(searchTimer);
  const request = ++searchRequest;
  const text = query.value.trim();
  byId('results').replaceChildren();
  byId('more-results').hidden = true;
  message(byId('search-status'));
  refreshBrowse();
  if (!text && !filters?.active) {
    if (!catalogue && catalogueRequest) showCatalogueLoading();
    else if (!catalogue && catalogueRetry.isConnected && !catalogueRetry.hidden) showCatalogueError();
    return;
  }
  if (!catalogue) showCatalogueLoading();
  clearTimeout(coldWarmTimer);
  const runSearch = async () => {
    try {
      if (!catalogue && text.length === 1 && !filters?.active) {
        // First typed character of a cold search: do not start the full search-index.json download, because the
        // next character usually routes to brand shards. If the collector pauses on one character, load the full
        // index so the one character results still appear exactly as before.
        preloadSearchRouter();
        window.setTimeout(() => {
          if (request !== searchRequest || catalogue || query.value.trim().length !== 1) return;
          preloadCatalogue().then(() => {
            if (request === searchRequest && query.value.trim().length === 1) search({ immediate: true });
          }).catch(() => { if (request === searchRequest) showCatalogueError(); });
        }, 1500);
        return;
      }
      if (!catalogue && text.length >= 2 && !filters?.active) {
        // Cold first search: answer from the router and the few routed brand shards while the full index is not loaded.
        coldSplitSearchBusy = true;
        const split = await getSplitSearch();
        const nicknamesWerePending = split ? !split.nicknamesSettled() : false;
        const answer = split && !catalogue ? await split.search(text).catch(() => ({ fallback: 'error' })) : null;
        if (request !== searchRequest) return;
        if (answer?.fallback && !catalogue && request === searchRequest) {
          // A partly typed query (for example "12" or "SB") can route to too many shards. Do not start the full
          // search-index.json download while the collector is still typing. If the query stays unchanged briefly,
          // or the field loses focus, load the full index so the fallback results still appear.
          coldSplitSearchBusy = false;
          deferColdFullIndex(request);
          return;
        }
        if (answer && !answer.fallback && !catalogue) {
          splitView = answer.view;
          clearCatalogueBusy();
          renderMatch(answer.match, text);
          await appendResults();
          // Nicknames stay non-blocking. If they arrive after this cold split search ran (for example "Batman"),
          // re-run the active search so nickname matches appear, only while the Vault is unlocked.
          if (nicknamesWerePending) splitNicknamesPromise().then(list => {
            if (!Array.isArray(list) || !list.length || catalogue || request !== searchRequest) return;
            if (query.value.trim() && !privateDataHidden()) search({ immediate: true });
          }).catch(() => {});
          // Load the full index afterwards so later searches, filters and saved views use it directly.
          // Warm the full index only after typing pauses, so it never competes with the shards of the next keystroke.
          afterPaint(() => {
            coldSplitSearchBusy = false;
            if (deferredWorkerAfterSearch) { deferredWorkerAfterSearch = false; registerVaultWorker(); }
            scheduleFullIndexWarm();
          });
          return;
        }
      }
      if (!catalogue) await preloadCatalogue();
      if (request !== searchRequest) return;
      clearCatalogueBusy();
      const match = text.length >= 2 ? catalogue.lookup.query(text) : {
        watches: catalogue.records, brandOnly: true
      };
      renderMatch(match, text);
      await appendResults();
    } catch {
      if (request === searchRequest) showCatalogueError();
    }
  };
  // Start catalogue loading and run search immediately without an artificial debounce stall.
  runSearch();
}

query.addEventListener('focus', () => { if (!catalogue) preloadSearchRouter(); });
query.addEventListener('input', () => search());
query.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    const first = byId('results').querySelector('button');
    if (first) first.focus();
    else search({ immediate: true });
  }
});
byId('more-results').addEventListener('click', async () => (await appendResults())?.focus());
byId('manual').addEventListener('click', () => destination === 'wishlist' ? wishlist.open() : openAdd());
// A tap that lands before the Wishlist view has loaded opens the same action once it is ready.
byId('manual-wanted').addEventListener('click', () => { if (!wishlistView) wishlist.open(); });
byId('add-wanted').addEventListener('click', () => {
  if (!wishlistView) loadWishlistView().then(() => startAdd('wishlist')).catch(wishlistUnavailable);
});

function openAdd() {
  duplicateRevision = undefined;
  byId('confirmation').textContent = 'Enter watch details';
  addForm.reset();
  addForm.elements.model.required = true;
  fillBinders(addForm.elements.binder);
  byId('save-watch').textContent = 'Add to My Collection';
  message(byId('add-error'));
  byId('search').hidden = true;
  addForm.hidden = false;
  addForm.elements.brand.focus();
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
  if (isLocked()) { message(byId('add-error'), 'Your Vault is locked. Reload to try again.'); return; }
  const submit = byId('save-watch');
  if (submit.disabled) return;
  submit.disabled = byId('cancel-add').disabled = true;
  try {
    await Promise.all([ensureStore(), ensurePortfolio()]);
    const current = db.load();
    if (current.error) throw Error(current.error);
    const fields = addForm.elements;
    const item = {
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
    const file = fields.photo.files[0];
    const prepared = file ? await preparePhoto(file) : null;
    state = await db.add({ ...item, purchase, purchase_date: fields.date.value }, current.revision);
    const watch = state.watches.at(-1);
    let notice = 'Watch added.';
    try {
      if (fields.binder.value) assignWatches([watch.id], fields.binder.value);
      if (prepared) {
        const store = await latestPhotos();
        await store.set(watch.id, prepared);
      }
    } catch {
      notice = 'Watch added. Check its binder and photo in watch details.';
    }
    closeAdd();
    render();
    status(notice);
  } catch (error) {
    message(byId('add-error'), error.message);
  } finally { submit.disabled = byId('cancel-add').disabled = false; }
});

for (const link of document.querySelectorAll('[data-full-vault]')) {
  link.addEventListener('click', event => {
    if (navigator.onLine) return;
    event.preventDefault();
    link.parentElement.querySelector('[data-vault-offline]').textContent =
      'The full Vault needs an internet connection. Reconnect and try again.';
  });
}

const updateOnline = () => {
  byId('offline').hidden = navigator.onLine;
  document.body.classList.toggle('is-offline', !navigator.onLine);
  if (navigator.onLine) {
    for (const feedback of document.querySelectorAll('[data-vault-offline]')) feedback.textContent = '';
  }
};
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);
window.addEventListener('storage', event => { if (ownsKey(event.key)) reloadCollection();
  else if (event.key === BINDERS || event.key === HISTORY) render(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    reloadCollection();
    if (wishlistView || hasWishlist()) wishlist.load();
    if (state.watches.length) latestPhotos().catch(() => {});
  }
});

function refreshChart() {
  for (const chip of byId('ranges').querySelectorAll('button')) {
    chip.setAttribute('aria-pressed', String(Number(chip.dataset.days) === range));
  }
  if (renderChart) renderChart(points, range, chartElements);
}

byId('ranges').addEventListener('click', event => {
  const chip = event.target.closest('[data-days]');
  if (chip) { range = Number(chip.dataset.days); refreshChart(); }
});

const onboardingCards = [
  'Track what your watches are worth',
  'Add a watch in seconds from 17,500+ watches',
  'Private: saved on your phone, no account'
];
function renderOnboarding() {
  const root = byId('onboarding');
  if (!onboarded && state.watches.length) {
    onboarded = true;
    savePreference('onboarded', true);
  }
  root.hidden = onboarded || Boolean(state.error || state.watches.length);
  byId('home').classList.toggle('welcome', !root.hidden);
  byId('home').classList.toggle('no-watches', !state.error && !state.watches.length);
  if (root.hidden) return;
  byId('tour-copy').textContent = [
    'Find your first watch and tap Add to save it as Owned or add it to your Wishlist.',
    'Filter by brand, metal, dial or size. Each unique watch you own counts once.',
    'Your collection is saved only in this browser on this device. Before changing phones, export an encrypted Full Vault backup from More. For sensitive details such as serial numbers, save an encrypted Full Vault backup and keep the passphrase somewhere safe, because a lost passphrase cannot be recovered.'
  ][onboardingStep];
  const last = onboardingStep === onboardingCards.length - 1;
  byId('onboarding-title').textContent = onboardingCards[onboardingStep];
  byId('onboarding-step').textContent = (onboardingStep + 1) + ' of ' + onboardingCards.length;
  byId('onboarding-next').hidden = last;
  byId('onboarding-add').hidden = false;
  const install = root.querySelector('[data-install]');
  install.dataset.onboardingReady = String(last);
  install.hidden = !last || install.dataset.installAvailable !== 'true';
}

function finishOnboarding(add) {
  onboarded = true;
  savePreference('onboarded', true);
  renderOnboarding();
  if (add) startAdd('collection');
  else byId('home-title').focus();
}

byId('onboarding-next').addEventListener('click', () => { onboardingStep++; renderOnboarding(); });
byId('onboarding-skip').addEventListener('click', () => finishOnboarding(false));
byId('onboarding-add').addEventListener('click', () => finishOnboarding(true));
let swipeStart;
byId('onboarding').addEventListener('touchstart', event => {
  swipeStart = [event.touches[0].clientX, event.touches[0].clientY];
}, { passive: true });
byId('onboarding').addEventListener('touchend', event => {
  if (!swipeStart) return;
  const [x, y] = swipeStart;
  const { clientX, clientY } = event.changedTouches[0];
  const dx = clientX - x;
  if (Math.abs(dx) > 45 && Math.abs(clientY - y) < 35) {
    onboardingStep = Math.max(0, Math.min(onboardingCards.length - 1, onboardingStep - Math.sign(dx)));
    renderOnboarding();
  }
  swipeStart = undefined;
});

function openCollectionView({ missing = false, sort = 'recent' } = {}) {
  byId('owned-query').value = byId('brand-filter').value = '';
  byId('watch-sort').value = sort;
  unvalued = missing;
  selection.clear();
  selecting = false;
  renderCollection();
  navigateTab('collection');
}

byId('view-all').addEventListener('click', () => openCollectionView({ sort: 'high' }));
byId('missing').addEventListener('click', () => openCollectionView({ missing: true }));
byId('owned-query').addEventListener('input', () => renderCollection());
for (const id of ['watch-sort', 'brand-filter']) {
  byId(id).addEventListener('change', () => renderCollection());
}
byId('reset-filters').addEventListener('click', () => {
  byId('owned-query').value = byId('brand-filter').value = '';
  unvalued = false;
  renderCollection();
});
byId('unvalued').addEventListener('click', () => { unvalued = !unvalued; renderCollection(); });

function setLayout(value) {
  layout = value;
  savePreference('layout', value);
  renderCollection();
}
byId('layout-toggle').addEventListener('click', () => setLayout(layout === 'grid' ? 'list' : 'grid'));
byId('layout-setting').addEventListener('change', event => setLayout(event.target.value));
byId('clear-history').addEventListener('click', () => {
  if (!window.confirm('Clear saved collection value history?')) return;
  try {
    localStorage.removeItem(HISTORY);
    noteChange();
    render();
    status('Value history cleared.');
  } catch { status('Value history could not be cleared.'); }
});

function toggleSelected(id) {
  if (selection.has(id)) selection.delete(id);
  else selection.add(id);
  renderCollection();
}

byId('start-compare').addEventListener('click', () => byId('select-watches').click());
byId('select-watches').addEventListener('click', () => {
  selecting = !selecting;
  if (!selecting) selection.clear();
  renderCollection();
});

function fillBinders(select, current = '') {
  const { binders } = binderData();
  select.replaceChildren(new Option('No binder', ''), ...binders.map(binder => new Option(caption(binder.name), binder.id)));
  select.value = current;
}

function assignWatches(ids, binderId) {
  const data = binderData();
  if (binderId && !data.binders.some(binder => binder.id === binderId)) throw Error('This binder no longer exists.');
  for (const id of ids) {
    if (!state.watches.some(watch => watch.id === id)) continue;
    if (binderId) data.assign[id] = binderId;
    else delete data.assign[id];
  }
  saveBinders(data);
}

function openBinderEditor(operation) {
  const { action, binder, ids } = operation;
  const dialog = byId('binder-dialog');
  const form = byId('binder-form');
  binderOperation = operation;
  const moving = action === 'move';
  byId('binder-title').textContent = moving ? 'Move to binder' : binder ? 'Rename binder' : 'New binder';
  byId('binder-name-label').hidden = moving;
  byId('binder-target-label').hidden = !moving;
  form.elements.name.required = !moving;
  form.elements.name.value = binder?.name ?? '';
  fillBinders(form.elements.target, moving && ids.length === 1 ? binderData().assign[ids[0]] : '');
  message(byId('binder-error'));
  showDialog(dialog, form);
  (moving ? form.elements.target : form.elements.name).focus();
}

byId('cancel-binder').addEventListener('click', requestClose);
byId('binder-form').addEventListener('submit', event => {
  event.preventDefault();
  const { action, binder, ids } = binderOperation;
  const fields = event.currentTarget.elements;
  try {
    let created;
    if (action === 'move') {
      assignWatches(ids, fields.target.value);
      selection.clear();
      selecting = false;
    } else {
      const data = binderData();
      const name = fields.name.value.trim();
      if (!name) throw Error('Enter a binder name.');
      if (action === 'rename') {
        const saved = data.binders.find(entry => entry.id === binder.id);
        if (!saved) throw Error('This binder no longer exists.');
        saved.name = name;
      } else {
        created = newId();
        data.binders.push({ id: created, name, created: today() });
      }
      saveBinders(data);
    }
    closeDialog();
    render();
    if (created) openView('binder', created);
    status(action === 'move' ? 'Binder updated.' : binder ? 'Binder renamed.' : 'Binder created.');
  } catch (error) { message(byId('binder-error'), error.message); }
});

function deleteBinder(binder) {
  if (!window.confirm('Delete ' + binder.name + '? Its watches will stay in your collection.')) return;
  try {
    const data = binderData();
    data.binders = data.binders.filter(entry => entry.id !== binder.id);
    data.assign = Object.fromEntries(Object.entries(data.assign).filter(([, id]) => id !== binder.id));
    saveBinders(data);
    render();
    history.back();
    status('Binder deleted.');
  } catch (error) { status(error.message); }
}

byId('move-selected').addEventListener('click', () => openBinderEditor({ action: 'move', ids: [...selection] }));
byId('delete-selected').addEventListener('click', async () => {
  const ids = [...selection];
  const current = state;
  if (!ids.length || !window.confirm('Delete ' + countLabel(ids.length) + ' from your collection?')) return;
  try {
    if (current.error) throw Error(current.error);
    const removing = new Set(ids);
    const watches = current.watches.filter(watch => !removing.has(watch.id));
    if (current.watches.length - watches.length !== removing.size) throw Error('The collection changed. Select the watches again.');
    const conflicts = current.conflicts.filter(([watch]) => !removing.has(watch.id));
    // Keep the revision check and commit every deletion in one store write.
    const { held, backed_up_on } = current;
    state = await db.restore({ watches, conflicts, held, backed_up_on }, 'replace', current.revision);
    let complete = true;
    for (const id of ids) {
      if (!await cleanDeletedWatch(id)) complete = false;
    }
    selection.clear();
    selecting = false;
    render();
    status(deletionNotice(ids.length, complete));
  } catch (error) { reloadCollection(); status(error.message); }
});

function addFacts(list, facts) {
  for (const [label, value] of Object.entries(facts)) {
    if (value == null || value === '') continue;
    const item = make('div');
    item.append(make('dt', label), make('dd', caption(value)));
    list.append(item);
  }
}

function setViewMenu(...controls) {
  const menu = byId('view-menu');
  menu.replaceChildren(...controls);
  menu.hidden = true;
  byId('view-options').hidden = !controls.length;
  byId('view-options').setAttribute('aria-expanded', 'false');
}

byId('view-options').addEventListener('click', () => {
  const menu = byId('view-menu');
  menu.hidden = !menu.hidden;
  byId('view-options').setAttribute('aria-expanded', String(!menu.hidden));
});

function renderView() {
  if (privateDataHidden()) return;
  const root = byId('view-content');
  if (view.type === 'watch') {
    const entry = ownedEntries().find(({ watch }) => watch.id === view.id) ??
      archivedEntries().find(({ watch }) => watch.id === view.id);
    if (entry) { renderDetail(root, entry); return; }
  } else {
    const { binders, assign } = binderData();
    const binder = binders.find(entry => entry.id === view.id);
    if (binder) {
      const watches = ownedEntries().filter(({ watch }) => assign[watch.id] === binder.id);
      const summary = collectionValue(watches.map(entry => entry.watch), prices);
      byId('pushed-title').textContent = caption(binder.name);
      setViewMenu(button('Rename binder', () => openBinderEditor({ action: 'rename', binder }), 'secondary'),
        button('Delete binder', () => deleteBinder(binder), 'danger'));
      const grid = make('ul', undefined, 'cards' + (layout === 'list' ? ' compact' : ''));
      grid.append(...watches.map(entry => ownedCard(entry)));
      root.replaceChildren(make('p', countLabel(watches.length) + ' · ' +
        (summary.total == null ? 'No values yet' : formatValue(summary.total)), 'binder-total'), grid);
      return;
    }
  }
  byId('pushed-title').textContent = view.type === 'watch' ? 'Watch details' : 'Binder';
  setViewMenu();
  root.replaceChildren(make('p', 'This item is no longer available.'));
}

function renderDetail(root, { watch, cents, label }) {
  byId('pushed-title').textContent = 'Watch details';
  const details = button('Edit', () => openValue(watch), 'secondary');
  const archived = Boolean(archiveMap()[watch.id]);
  const archiveButton = archived
    ? button('Unarchive', () => setWatchArchived(watch, false), 'secondary')
    : button('Archive', () => openArchiveDialog(watch), 'secondary');
  archiveButton.id = 'archive-watch';
  setViewMenu(button('Edit', () => openValue(watch), 'secondary'),
    button('Move to binder', () => openBinderEditor({ action: 'move', ids: [watch.id] }), 'secondary'),
    archiveButton,
    button('Delete', () => { openValue(watch); confirmWatchDeletion(true); byId('keep-watch').focus(); }, 'danger'));
  const photo = photoOf(watch, { large: true, credit: true });
  photo.classList.add('detail-photo');
  const controls = make('div', undefined, 'actions photo-actions');
  const input = make('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.hidden = true;
  input.addEventListener('change', () => {
    if (input.files[0]) updatePhoto(watch, input.files[0]);
  });
  const hasPhoto = photos?.has(watch.id);
  controls.append(input, button(hasPhoto ? 'Change photo' : 'Add your photo', () => input.click(), 'secondary'));
  if (hasPhoto) controls.append(button('Remove photo', () => {
    if (window.confirm('Remove your photo from this watch?')) updatePhoto(watch);
  }, 'secondary'));
  const overview = make('div', undefined, 'detail-overview');
  overview.append(make('h2', watchName(watch)), make('p', caption(watch.reference), 'reference'));
  if (archived) {
    const info = archiveMap()[watch.id];
    const note = make('p', reasonLabel(info.reason) + (info.archived_on ? ' · archived ' + longDate(info.archived_on) : '') +
      ' · not counted in your active collection', 'notice archived-note');
    note.setAttribute('role', 'note');
    overview.append(note);
  }
  overview.append(
    make('p', cents == null ? 'Add value' : formatValue(cents), 'detail-value'));
  if (wrist) overview.append(wrist.detailWrist(watch));
  if (cents != null) overview.append(make('p', sourceLabel(label), 'label'));
  const values = make('section', undefined, 'surface detail-section');
  const list = make('dl', undefined, 'facts');
  const difference = cents != null && watch.purchase != null ? BigInt(cents) - BigInt(watch.purchase) : null;
  addFacts(list, {
    'Personal Estimate': watch.estimate == null ? 'Add an estimate' : formatValue(watch.estimate),
    'Owner Purchase Price': watch.purchase == null ? 'Not entered' : formatValue(watch.purchase),
    'Purchase date': watch.purchase_date ? longDate(watch.purchase_date) : '',
    'Gain/loss': difference == null || !signedValue ? '' : signedValue(difference)
  });
  if (difference) list.lastElementChild.dataset.trend = difference > 0n ? 'up' : 'down';
  values.append(make('h2', 'Value'), list);
  const market = marketPanel(prices?.forWatch(watch), watch);
  market.append(shoppingLink(watch));
  const info = make('section', undefined, 'surface detail-section');
  const record = exactRecord(watch, catalogue);
  if (record) info.append(familyProgress(record));
  renderSpecs(info, record, watch);
  const ownership = make('dl', undefined, 'facts');
  const { binders, assign } = binderData();
  addFacts(ownership, {
    Binder: binders.find(entry => entry.id === assign[watch.id])?.name ?? 'No binder',
    Condition: watch.condition, 'Box and papers': watch.box_papers, Notes: watch.notes
  });
  info.append(make('h2', 'Ownership'), ownership);
  const shortcut = button('Compare', () => openCardCompare(watch), 'secondary card-compare');
  shortcut.setAttribute('aria-label', 'Compare ' + watchName(watch) + (watch.reference ? ' ' + watch.reference : ''));
  root.replaceChildren(photo, controls, overview, market, values, info, shortcut, details);
}

async function updatePhoto(watch, file) {
  if (photoBusy) return;
  photoBusy = true;
  status(file ? 'Saving your photo…' : 'Removing your photo…');
  try {
    const store = await latestPhotos();
    const prepared = file && await preparePhoto(file);
    if (!db.load().watches.some(entry => entry.id === watch.id)) throw Error('This watch is no longer in your collection.');
    if (prepared) await store.set(watch.id, prepared);
    else await store.remove(watch.id);
    status(file ? 'Photo saved.' : 'Photo removed.');
  } catch (error) { status(error.message); }
  finally { photoBusy = false; render(); }
}

const handedOff = window.__vaultBoot;
if (handedOff) {
  handedOff.abort();
  if (handedOff.splitView) splitView = handedOff.splitView;
  if (handedOff.nicknamesPromise) splitNicknames = handedOff.nicknamesPromise;
  if (handedOff.swRegistered) workerRequested = true;
}
const initialTab = handedOff?.tab || 'home';
history.replaceState({ vaultTab: initialTab, vaultIndex: 0 }, '');
showTab(initialTab, { focus: false });
updateOnline();
reloadCollection();
if (vaultHasData()) {
  const afterErase = 'Erase All finished, but new Vault data was saved on this device right after. Nothing new was erased; check your collection and save a backup if you want to keep it.';
  for (const id of ['erase-feedback', 'status']) {
    const node = document.getElementById(id);
    if (node?.textContent?.includes('permanently erased')) node.textContent = afterErase;
  }
}
if (handedOff && initialTab === 'add' && query.value.trim()) {
  search({ immediate: true });
}

window.addEventListener('vault-unlocked', () => { privateDomCleared = false; reloadCollection(); latestPhotos().catch(() => {}); });

// ---------- Phase 2 (Dec 26, 2026): archive, Wishlist move, status indicators, recovery escape hatch ----------

function setWatchArchived(watch, archive, reason = 'other') {
  try {
    const map = archiveMap();
    const at = new Date().toISOString();
    const details = { reason, archived_on: today() };
    saveArchive(archive ? archiveWatch(map, watch.id, details) : unarchiveWatch(map, watch.id),
      watch.id, archive ? { status: 'archived', at, ...details } : { status: 'active', at });
  } catch (error) {
    status('This watch could not be ' + (archive ? 'archived' : 'unarchived') + '. Nothing was changed. ' + (error?.message ?? ''));
    return;
  }
  render();
  status(archive
    ? watchName(watch) + ' was archived. It stays saved under Archived and is left out of active collection counts and values.'
    : watchName(watch) + ' is back in your active collection.');
  byId('pushed-title')?.focus?.();
}

function openArchiveDialog(watch) {
  let dialog = byId('archive-dialog');
  if (!dialog) {
    dialog = make('dialog', undefined, 'sheet');
    dialog.id = 'archive-dialog';
    dialog.setAttribute('aria-labelledby', 'archive-title');
    const title = make('h2', 'Archive this watch?'); title.id = 'archive-title';
    const name = make('p'); name.id = 'archive-watch-name';
    const copy = make('p', 'Archived watches stay saved with their photos, notes and details, but are left out of active collection counts and values. You can unarchive them at any time.');
    const label = make('label', 'Reason');
    const select = make('select'); select.id = 'archive-reason';
    for (const [value, text] of [['sold', 'Sold'], ['traded', 'Traded'], ['gifted', 'Gifted'], ['other', 'Other']]) {
      const option = make('option', text); option.value = value; select.append(option);
    }
    label.htmlFor = 'archive-reason';
    label.append(select);
    const actions = make('div', undefined, 'actions');
    const confirm = button('Archive watch', () => {
      const target = dialog.watch;
      dialog.close();
      if (target) setWatchArchived(target, true, select.value);
    }, 'primary');
    const cancel = button('Cancel', () => dialog.close(), 'secondary');
    actions.append(confirm, cancel);
    dialog.append(title, name, copy, label, actions);
    document.body.append(dialog);
  }
  dialog.watch = watch;
  byId('archive-watch-name').textContent = watchName(watch) + (watch.reference ? ' · ' + watch.reference : '');
  byId('archive-reason').value = 'sold';
  if (typeof dialog.showModal === 'function') dialog.showModal(); else dialog.setAttribute('open', '');
  byId('archive-reason').focus();
}

byId('show-archived')?.addEventListener('click', () => {
  showArchived = !showArchived;
  selection.clear();
  renderCollection();
});

let movingWanted = false;
async function moveWantedToCollection(wish, control) {
  if (movingWanted) return;
  movingWanted = true;
  if (control) control.disabled = true;
  try {
    await Promise.all([ensureStore(), ensurePortfolio()]);
    const { openWishlist } = await import('./wishlist.mjs');
    const result = await moveWishlistToCollection({
      wish, db, wishlist: openWishlist(),
      confirmDuplicate: () => window.confirm('This watch is already in your collection. Move it anyway and add another copy?')
    });
    if (result.cancelled) { status('Move cancelled. Your Wishlist is unchanged.'); return; }
    state = db.load();
    render();
    wishlist.load();
    const saved = state.watches.find(entry => entry.id === result.watch.id);
    status(watchName(result.watch) + ' was moved to your collection. Add the purchase price and date if you want.');
    if (saved) {
      openView('watch', saved.id, 'collection');
      openValue(saved, true);
    }
  } catch (error) {
    if (error?.rollbackFailed) {
      // The added collection record is still saved. Refresh so the collector can see and review both copies.
      try { state = db.load(); render(); wishlist.load(); } catch { /* The message below still explains what happened. */ }
    }
    status(error?.message ?? 'This watch could not be moved. Nothing was changed.');
  } finally {
    movingWanted = false;
    if (control) control.disabled = false;
  }
}

function ensurePanel(id, anchorId, where = 'afterend') {
  let panel = byId(id);
  if (panel) return panel;
  const anchor = byId(anchorId);
  if (!anchor) return null;
  panel = make('section', undefined, 'surface vault-phase2-panel');
  panel.id = id;
  anchor.insertAdjacentElement(where, panel);
  return panel;
}

function renderValueCategories(watches) {
  const panel = ensurePanel('value-categories', 'value-method');
  if (!panel) return;
  if (state.error || !watches.length) { panel.hidden = true; return; }
  panel.hidden = false;
  const data = valueCategories(watches, prices);
  const heading = make('h2', 'Value breakdown');
  heading.id = 'value-categories-title';
  panel.setAttribute('aria-labelledby', heading.id);
  const list = make('dl', undefined, 'facts');
  const rows = [
    ['Total purchase cost', data.purchase, 'watches with a purchase price'],
    ['Personal estimated value', data.estimate, 'watches with your estimate'],
    ['Verified price total', data.retail, 'watches with a verified price'],
    ['Recorded service expenses', data.service, 'service records with a cost']
  ];
  for (const [label, item, noun] of rows) {
    list.append(make('dt', label), make('dd', (item.cents == null ? 'Not recorded' : formatValue(item.cents)) +
      ' · ' + item.count + ' ' + (item.count === 1 ? noun.replace('watches', 'watch').replace('records', 'record') : noun)));
  }
  if (data.gain.count) {
    list.append(make('dt', 'Estimated gain or loss'), make('dd', (signedValue ? signedValue(data.gain.cents) : formatValue(data.gain.cents)) +
      ' · ' + data.gain.count + (data.gain.count === 1 ? ' watch' : ' watches') + ' with a purchase price and a current value'));
  }
  const note = make('p', 'These figures measure different things. A retail or verified price is not a resale value, and a purchase price is not a current market value. Archived watches are not included.', 'label');
  panel.replaceChildren(heading, list, note);
}

function renderVaultStatus(watches) {
  const panel = ensurePanel('vault-status', 'collection-progress');
  if (!panel) return;
  panel.hidden = false;
  panel.setAttribute('aria-labelledby', 'vault-status-title');
  const heading = make('h2', 'Vault status');
  heading.id = 'vault-status-title';
  let sealed = false;
  try { sealed = Boolean(localStorage.getItem('mrtictoctalk:vault-sealed:v1')); } catch { /* Storage unavailable. */ }
  const encryption = make('p', sealed
    ? 'Encryption: on. Your Vault is encrypted on this device with your passphrase.'
    : 'Encryption: off. Your Vault is stored without encryption on this device. Passphrase protection is paused while we improve it. You can still save an encrypted backup.');
  encryption.id = 'vault-encryption-status';
  const backup = make('p', backupStatusText(verifiedBackupDate(), watches.length));
  backup.id = 'vault-backup-status';
  const storage = make('p', storageText(storageEstimate));
  storage.id = 'vault-storage-status';
  const local = make('p', 'Your collection is saved only in this browser on this device. Nothing is uploaded, and clearing browser data removes it, so keep a backup.', 'label');
  panel.replaceChildren(heading, encryption, backup, storage, local);
  if (navigator.storage?.estimate && Date.now() - storageEstimateAt > 30000) {
    storageEstimateAt = Date.now();
    navigator.storage.estimate().then(estimate => {
      storageEstimate = estimate;
      const node = byId('vault-storage-status');
      if (node) node.textContent = storageText(estimate);
    }).catch(() => {});
  }
}

function downloadText(text, name) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showRecoveryProblem(messageText) {
  let box = byId('recovery-problem');
  if (!box) {
    box = make('div', undefined, 'notice recovery-problem');
    box.id = 'recovery-problem';
    box.setAttribute('role', 'alert');
    byId('status').after(box);
  }
  const text = make('p', messageText);
  const feedback = make('p');
  feedback.setAttribute('role', 'status');
  const actions = make('div', undefined, 'actions');
  const exportButton = button('Export current Vault data (unencrypted)', async () => {
    try {
      const database = await ensureStore();
      const backupModule = await import('./backup.js');
      if (!window.confirm(backupModule.UNENCRYPTED_EXPORT_WARNING + '\n\nDownload this unencrypted copy now?')) return;
      const bundle = await backupModule.buildBundle({ db: database, latestPhotos });
      downloadText(JSON.stringify(bundle, null, 2) + '\n', 'MrTicTocTalk-Full-Vault-Bundle.json');
      feedback.textContent = 'Backup generated: your current Vault data was exported. Keep the file private.';
    } catch (error) {
      feedback.textContent = 'The export could not be created: ' + (error?.message ?? error);
    }
  }, 'secondary');
  const discard = button('Discard broken recovery record', async () => {
    if (!window.confirm('Discard the broken recovery record? The records and photos from before the interrupted import will not come back. Your current Vault records and photos stay as they are now.')) return;
    try {
      const backupModule = await import('./backup.js');
      await runExclusive('recover', () => backupModule.discardImportJournal());
      box.remove();
      reloadCollection();
      status('The broken recovery record was discarded. Your current Vault records were kept.');
    } catch (error) {
      feedback.textContent = error?.message ?? 'The recovery record could not be discarded.';
    }
  }, 'danger');
  actions.append(exportButton, discard);
  box.replaceChildren(text, actions, feedback);
}

// If an import was interrupted (browser closed, tab killed, storage failure), put back the records and photos
// saved before that import. Only loads the backup module when an unfinished import journal exists.
async function recoverInterruptedImportIfNeeded() {
  try {
    if (isLocked()) return;
    if (localStorage.getItem('mrtictoctalk:vault-sealed:v1')) await ensureVaultSecurity();
    if (!localStorage.getItem('mrtictoctalk:app-import-journal:v1')) {
      // Clean startup: remove photo recovery copies left behind when no import journal exists.
      const { cleanupOrphanPhotoCopies } = await import('./backup.js');
      await cleanupOrphanPhotoCopies().catch(() => {});
      return;
    }
    const recovery = await runExclusive('recover', async () => {
      const { recoverInterruptedImport, consumeRecoveryNotice, lastRecoveryOutcome } = await import('./backup.js');
      const restored = await recoverInterruptedImport(latestPhotos);
      return { restored, notice: consumeRecoveryNotice(), outcome: lastRecoveryOutcome() };
    });
    if (recovery.restored) {
      reloadCollection();
      latestPhotos().catch(() => {});
      byId('status').textContent = 'An earlier import did not finish. Your records and photos from before that import were restored.';
    } else if (recovery.outcome === 'kept-newer' || recovery.notice) {
      reloadCollection();
      latestPhotos().catch(() => {});
      byId('status').textContent = recovery.outcome === 'kept-newer'
        ? 'An earlier import did not finish, and changes were added afterward, so the imported watches were kept. The import may be incomplete. To restore cleanly, save a backup of anything you added if needed, use Erase All, and then import your original backup file.'
        : recovery.notice;
    }
    byId('recovery-problem')?.remove();
  } catch (error) {
    if (isLocked()) return;
    showRecoveryProblem('An earlier import did not finish, and its recovery could not be completed: ' +
      (error?.message ?? error) + ' Your current records were not deleted. Choose an option below.');
  }
}
recoverInterruptedImportIfNeeded();
window.addEventListener('vault-unlocked', () => { recoverInterruptedImportIfNeeded(); });

subscribeVaultLock(lockState => { if (lockState?.locked) clearPrivateVaultDom(); });
window.addEventListener('vault-erased', () => clearPrivateVaultDom());

// Boot never fetches or parses the compact search index before window load, first paint and idle time,
// so cached reloads stay fast on throttled phones. Opening Add, focusing search or any catalogue picker
// used to call preloadCatalogue() directly; cold Add and search focus now preload only the split router.
function afterLoadAndIdle(task) {
  const idle = () => {
    if (window.requestIdleCallback) window.requestIdleCallback(() => task(), { timeout: 1500 });
    else window.setTimeout(task, 1200);
  };
  const painted = () => requestAnimationFrame(() => requestAnimationFrame(idle));
  if (document.readyState === 'complete') painted();
  else window.addEventListener('load', painted, { once: true });
}

// Boot never fetches or parses search-index.json or observations.json automatically on cached reloads.
// Opening Add or focusing search preloads only the small split search router, never search-index.json.
// The small split search router (about 26 KB gzip) is fetched after load, first paint and idle time so a cold
// first search can route to brand shards. It never blocks startup paint, and saved views never use it.
afterLoadAndIdle(() => { if (!catalogue) getSplitSearch().then(split => split?.preloadRouter().catch(() => {})); });
afterLoadAndIdle(() => { if (tab !== 'add') { ensureInstall(); ensureErase(); } });

