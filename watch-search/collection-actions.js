import { has, longDate, openCollection, ownsKey } from './collection-store.js';
import { classifySource, display, sourceLinkLabel, titleOf } from './lookup.js';
import { catalogueSpecs, loadPhotos, photoFor, watchPhoto } from './photos.js';

export const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};

export function button(label, action, className) {
  const control = make('button', label, className);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

export function link(label, href, className) {
  const control = make('a', label, className);
  control.href = href;
  return control;
}

const SEALED_KEYS = ['mrtictoctalk:vault-sealed:v1', 'mrtictoctalk:vault-sealed-staging:v1'];
const PROTECTED_MSG = 'Your Vault is protected. Open the app to add or change watches.';
const PROTECTED_EXPORT_MSG = 'Your Vault is protected. Open the app to export a backup.';
export const DAMAGED_MSG = 'Saved collection data could not be read. The original data is preserved. Open the app to recover it.';
export const isDamaged = msg => typeof msg === 'string' && msg.includes('Restore a valid backup');
const BUSY_MSG = 'Another tab is finishing a change. Wait a moment and try again.';

export const isSealed = () => {
  try { return SEALED_KEYS.some(key => localStorage.getItem(key) !== null); }
  catch { return false; }
};
export const showSealed = (el, msg = PROTECTED_MSG) => {
  el.replaceChildren(msg + ' ', link("Open Collector's Vault", '/app/'));
};
export const showProtectedExport = el => showSealed(el, PROTECTED_EXPORT_MSG);
const protectedError = () => Object.assign(Error(PROTECTED_MSG), { protectedVault: true });
export const beforeWrite = () => { if (isSealed()) throw protectedError(); };

// The app imports the small helpers in this file, so loading it must not take the lock.
// Only pages that show collection controls hold it, from holdVaultLock().
let lockReady = false;
let lockWait;
export function holdVaultLock() {
  if (lockWait) return;
  if (!globalThis.navigator?.locks?.request) {
    lockReady = true;
    lockWait = Promise.resolve(true);
    return;
  }
  let done;
  lockWait = new Promise(resolve => { done = resolve; });
  const ready = () => { lockReady = true; done(true); };
  navigator.locks.request('mrtictoctalk:vault-open', { mode: 'shared' }, () => {
    ready();
    return new Promise(() => {});
  }).catch(() => {
    // A rejected request never held the lock. Do not treat it as held; the next action asks again.
    if (!lockReady) { lockWait = undefined; done(false); }
  });
}
export async function waitForVaultLock(timeoutMs = 1500) {
  holdVaultLock();
  if (lockReady) return;
  let timer;
  const ok = await Promise.race([
    lockWait,
    new Promise(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); })
  ]);
  clearTimeout(timer);
  if (!ok && !lockReady) throw Error(BUSY_MSG);
}

const pageStorage = {
  get length() { return localStorage.length; },
  key: index => localStorage.key(index),
  getItem: key => localStorage.getItem(key),
  setItem: (key, value) => { beforeWrite(); localStorage.setItem(key, value); },
  removeItem: key => { beforeWrite(); localStorage.removeItem(key); }
};
const rawStore = openCollection(pageStorage);
export const store = { load: rawStore.load };
for (const name of ['add', 'update', 'remove', 'clear']) {
  store[name] = async (...args) => {
    await waitForVaultLock();
    beforeWrite();
    try { return await rawStore[name](...args); }
    catch (error) {
      if (error?.message === 'Your change was not saved. Allow site storage or free up browser space, then try again.') beforeWrite();
      throw error;
    }
  };
}

const counter = () => document.getElementById('mine');
export function setCount(state) {
  const mine = counter();
  if (!mine) return;
  try {
    state ??= store.load();
    mine.textContent = state.error ? 'My Collection' : 'My Collection (' + state.watches.length + ')';
  } catch { mine.textContent = 'My Collection'; }
}

export function itemOf(record, photos) {
  const photo = photoFor(record, photos);
  return {
    ...(record.id ? { catalogue_id: record.id, source: 'catalogue' } : { source: 'manual' }),
    brand: record.maker, model: record.model || record.collection, reference: record.reference,
    era: record.id ? 'modern' : 'unknown', collection: record.collection, specs: catalogueSpecs(record), matched_by: 'catalogue',
    ...(photo.matched ? { photo_id: photo.matched } : {})
  };
}

const use = (name, ...args) => import('./collection.js').then(module => module[name](...args));

function viewCollection() {
  if (document.body.matches('.page-vault')) {
    document.querySelector('#register h2').focus();
  } else if (document.querySelector('.find #vault')) {
    use('showCollection');
  } else {
    location.assign('/collector-vault/#register');
  }
}

export function collectionActions(host, record, { short = false, onSave } = {}) {
  holdVaultLock();
  const item = itemOf(record);
  const actions = make('div', undefined, 'watch-add-actions');
  const feedback = make('p', '', 'watch-feedback');
  feedback.setAttribute('role', 'status');
  const add = button(short ? 'Add' : 'Add to My Collection', async () => {
    add.disabled = true;
    try {
      await waitForVaultLock();
      if (isSealed()) { showSealed(feedback); return; }
      const photos = await loadPhotos().catch(() => undefined);
      if (isSealed()) { showSealed(feedback); return; }
      const snapshot = store.load();
      if (snapshot.error) throw new Error(snapshot.error);
      const state = has(snapshot, item.catalogue_id) ? snapshot : await store.add(itemOf(record, photos), snapshot.revision);
      onSave?.(record);
      document.dispatchEvent(new Event('collectionchange', { detail: state }));
      feedback.textContent = 'Saved to My Collection.';
      view.focus({ preventScroll: true });
    } catch (error) {
      update();
      if (error?.protectedVault) showSealed(feedback);
      else feedback.textContent = error.message;
    } finally {
      add.disabled = false;
    }
  });
  add.setAttribute('aria-label', short ? 'Add ' + titleOf(record) : 'Add to My Collection');
  const view = button('In My Collection ✓ (View)', viewCollection);
  const details = button('Add what you paid', async () => {
    const state = store.load();
    const saved = state.watches.find(watch => watch.catalogue_id === item.catalogue_id);
    if (!saved) return;
    host.querySelector('.vault-panel')?.remove();
    const panel = make('div', undefined, 'vault-panel');
    host.append(panel);
    const form = await use('editWatch', panel, saved, state.revision);
    form.elements.purchase.focus();
  });
  const again = button('Add another', () => use('addPanel', host, item));
  if (short) {
    // The compact row keeps its primary action in thumb reach. The details panel is
    // opened by a separate control so that saving is always one tap.
    details.classList.add('watch-add-detail');
    again.classList.add('watch-add-detail');
  }
  actions.append(add, view, details, again, feedback);
  function update(state) {
    try {
      const saved = has(state ?? store.load(), record.id);
      add.hidden = saved;
      view.hidden = details.hidden = again.hidden = !saved;
    } catch {
      add.hidden = false;
      view.hidden = details.hidden = again.hidden = true;
    }
  }
  actions.updateCollection = update;
  update();
  return actions;
}

if (typeof document !== 'undefined') {
  const updateAll = state => document.querySelectorAll('.watch-add-actions').forEach(node => node.updateCollection?.(state));
  document.addEventListener('collectionchange', event => updateAll(event.detail));
  window.addEventListener('storage', event => { if (ownsKey(event.key)) updateAll(); });
}

// Records checked on the maker's current product pages carry no status and are current. Discontinued and vintage
// records carry their documented status.
export function productionLabel(record) {
  const status = record.production_status ?? 'current';
  return { current: 'Current', discontinued: 'Discontinued', vintage: 'Vintage', limited: 'Limited edition' }[status] ?? 'Current';
}

export function watchCard(record, options = {}) {
  const card = make('li', undefined, 'find-card');
  const heading = make('div', undefined, 'watch-card-photo');
  heading.append(watchPhoto(record, { size: 96, badge: true }), make('h3', titleOf(record)));
  card.append(heading);
  if (options.nickname) {
    const nickText = options.nickname.nickname + '. Fan nickname, not an official name.' +
      (options.nickname.note ? ' ' + options.nickname.note : '');
    card.append(make('p', nickText, 'watch-nickname'));
  }
  const sourceClass = classifySource(record);
  const facts = make('dl');
  for (const [label, value] of [['Collection', record.collection], ['Model', record.model], ['Reference number', record.reference],
    ['Maker code', record.product_code], ['Dial', record.dial], ['Bezel', record.bezel], ['Bracelet', record.bracelet],
    ['Case size', record.case_size_mm && record.case_size_mm + ' mm'], ['Case material', record.metal],
    ['Production status', productionLabel(record)], ['Source classification', sourceClass]]) {
    if (value) facts.append(make('dt', label), make('dd', display(value)));
  }
  const source = make('p', 'Checked ' + longDate(record.checked_on) + ' · Source: ' + sourceClass + '. ', 'hint');
  if (record.source_url) source.append(link(sourceLinkLabel(record), record.source_url));
  card.append(facts, source, collectionActions(card, record, options), link('Report an Error', '/privacy/#changes-and-contact'));
  return card;
}
