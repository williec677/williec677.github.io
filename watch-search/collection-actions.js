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

const store = openCollection();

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
  const item = itemOf(record);
  const actions = make('div', undefined, 'watch-add-actions');
  const feedback = make('p', '', 'watch-feedback');
  feedback.setAttribute('role', 'status');
  const add = button(short ? 'Add' : 'Add to My Collection', async () => {
    add.disabled = true;
    try {
      if (localStorage.getItem('mrtictoctalk:vault-sealed:v1') !== null) { feedback.replaceChildren('Your Vault is protected. Open the app to add or change watches. ', link("Open Collector's Vault", '/app/')); return; }
      const photos = await loadPhotos().catch(() => undefined);
      const snapshot = store.load();
      if (snapshot.error) throw new Error(snapshot.error);
      const state = has(snapshot, item.catalogue_id) ? snapshot : await store.add(itemOf(record, photos), snapshot.revision);
      onSave?.(record);
      document.dispatchEvent(new Event('collectionchange', { detail: state }));
      feedback.textContent = 'Saved to My Collection.';
      view.focus({ preventScroll: true });
    } catch (error) {
      update();
      feedback.textContent = error.message;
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
