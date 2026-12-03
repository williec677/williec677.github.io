import { modelLabel } from './model.mjs';
import { backupText, dollarsToCents, has, MAX_FILE, needsBackup, openCollection, skippedNote, titleOf, today } from './collection-store.mjs';

const store = openCollection();
const make = (tag, text, cls) => {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
};
const button = (label, action, cls) => {
  const el = make('button', label, cls);
  el.type = 'button';
  el.addEventListener('click', action);
  return el;
};
let seq = 0;
const allBrands = () => [...(document.getElementById('brand')?.options ?? [])].slice(1).map(option => option.value);
const REMINDER = 'Your collection is saved only in this browser on this device. Clearing browser data or using private browsing erases it. Download a backup now and then.';
const money = cents => cents == null ? '' : (cents / 100).toFixed(2).replace(/\.00$/, '');

function field(form, label, control, hint) {
  const id = 'f' + ++seq;
  control.id = id;
  const wrap = make('div', undefined, 'field');
  const tag = make('label', label);
  tag.htmlFor = id;
  wrap.append(tag);
  if (hint) {
    const note = make('p', hint, 'hint');
    note.id = id + 'h';
    control.setAttribute('aria-describedby', note.id);
    wrap.append(note);
  }
  wrap.append(control);
  form.append(wrap);
  return control;
}
function input(name, value = '', type = 'text') {
  const el = make('input');
  Object.assign(el, { name, type, value: value ?? '' });
  el.autocomplete = 'off';
  return el;
}
function select(name, options, value = '') {
  const el = make('select');
  el.name = name;
  for (const [text, val = text] of options) el.append(Object.assign(make('option', text), { value: val }));
  el.value = value ?? '';
  return el;
}
const ERAS = [['Not sure', 'unknown'], ['Modern (made recently)', 'modern'], ['Vintage (older)', 'vintage']];
const CONDITION = [['Skip', ''], ['Like new'], ['Very good'], ['Good'], ['Worn'], ['Needs repair'], ['Not sure']];
const BOX = [['Skip', ''], ['Box and papers'], ['Box only'], ['Papers only'], ['Neither'], ['Not sure']];

// The form shows the watch identity and keeps every optional detail folded away.
function watchForm(item, { identity, brands = allBrands(), onSave, onCancel, saveLabel = 'Save', editing = false, ask = '' }) {
  const form = make('form', undefined, 'vault-form');
  form.noValidate = true;
  const status = make('p', '', 'vault-status');
  status.setAttribute('role', 'status');
  if (identity) {
    const list = make('datalist');
    list.id = 'brands' + ++seq;
    list.append(...['Not sure', ...brands].map(name => Object.assign(make('option'), { value: name })));
    const brand = field(form, 'Brand', input('brand', item.brand), 'Type to search, or choose Not sure.');
    brand.setAttribute('list', list.id);
    form.append(list);
    field(form, 'Model or name', input('model', item.model === 'Unidentified watch' ? '' : item.model), 'Leave blank if you are not sure.');
    field(form, 'Reference number (optional)', input('reference', item.reference), 'Often on the case back or papers. Leave blank to skip.');
  } else if (!editing) {
    form.append(make('p', ask || 'Save ' + titleOf(item) + ' to My Collection?', 'vault-title'));
  }
  const more = make('details');
  more.open = editing;
  more.append(make('summary', 'Add optional details (you can skip this)'));
  field(more, 'Age of the watch', select('era', ERAS, item.era ?? 'unknown'));
  field(more, 'Date you got it', input('purchase_date', item.purchase_date, 'date'));
  const price = field(more, 'Price you paid in US dollars', input('purchase', money(item.purchase)), 'Private. Stays on this device.');
  price.inputMode = 'decimal';
  const guess = field(more, 'What you think it is worth', input('estimate', money(item.estimate)), 'Your own guess. Private.');
  guess.inputMode = 'decimal';
  field(more, 'Condition', select('condition', CONDITION, item.condition));
  field(more, 'Box and papers', select('box_papers', BOX, item.box_papers));
  field(more, 'Next service date', input('next_service', item.next_service, 'date'));
  const notes = make('textarea');
  notes.name = 'notes';
  notes.value = item.notes ?? '';
  notes.maxLength = 2000;
  field(more, 'Notes', notes);
  const save = make('button', saveLabel, 'primary');
  save.type = 'submit';
  const actions = make('div', undefined, 'vault-actions');
  actions.append(save, button('Cancel', onCancel, 'quiet'));
  form.append(more, actions, status);
  form.addEventListener('submit', event => {
    event.preventDefault();
    // A double tap must never save twice.
    if (save.disabled) return;
    save.disabled = true;
    const data = Object.fromEntries(new FormData(form));
    try {
      const next = { ...item, ...data, purchase: dollarsToCents(data.purchase), estimate: dollarsToCents(data.estimate) };
      onSave(next, status);
    } catch (error) {
      status.textContent = error.message;
      save.disabled = false;
    }
  });
  return { form, save };
}

const counter = () => document.getElementById('mine');
function setCount(state) {
  const mine = counter();
  if (mine) mine.textContent = 'My Collection (' + state.watches.length + ')';
}

function download(state, status) {
  let link;
  try {
    const blob = new Blob([backupText(state)], { type: 'application/json' });
    link = make('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'my-collection-' + today() + '.json';
    document.body.append(link);
    link.click();
  } catch {
    if (status) status.textContent = 'The backup could not be made in this browser. Nothing was changed.';
    return state;
  } finally {
    link?.remove();
    if (link?.href) setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  // Recorded only once the download has been handed to the browser.
  const next = store.markBackedUp();
  if (status) status.textContent = 'Backup downloaded. Keep the file somewhere safe, like your email or cloud drive.';
  return next;
}

function saved(panel, state) {
  setCount(state);
  const done = make('p', 'Saved to My Collection. You have ' + state.watches.length +
    (state.watches.length === 1 ? ' watch.' : ' watches.'), 'vault-done');
  done.setAttribute('role', 'status');
  panel.replaceChildren(done);
  const status = make('p', '', 'vault-status');
  status.setAttribute('role', 'status');
  if (needsBackup(state)) {
    panel.append(make('p', REMINDER, 'vault-note'), button('Download a backup', () => download(store.load(), status), 'primary'));
  }
  panel.append(button('See My Collection', () => showCollection()), status);
  done.tabIndex = -1;
  done.focus();
}

// After a save the card says so. Add another asks first, so a second copy is never an accident.
// A search result becomes a collection item.
const asItem = value => value.maker ? { catalogue_id: value.id, brand: value.maker, model: modelLabel(value),
  reference: value.reference_number, era: value.historical ? 'vintage' : 'unknown', source: 'catalogue' } : value;

export function markSaved(trigger, item, card) {
  item = asItem(item);
  if (!trigger?.isConnected || trigger.dataset.again) return;
  const view = button('In My Collection \u2713 (View)', () => showCollection());
  const again = button('Add another', () => addPanel(card, item, again), 'quiet');
  again.dataset.again = '1';
  trigger.replaceWith(view, again);
}

// Tap one opens this panel. Tap two is Save.
export function addPanel(host, item, trigger) {
  item = asItem(item);
  host.querySelector('.vault-panel')?.remove();
  const panel = make('div', undefined, 'vault-panel');
  let again = false;
  try { again = has(store.load(), item.catalogue_id); } catch {}
  const { form, save } = watchForm(item, {
    ask: again ? 'Already in your collection. Add another?' : '', saveLabel: again ? 'Yes, add another' : 'Save',
    onSave(next) {
      saved(panel, store.add(next));
      markSaved(trigger, item, host);
    },
    onCancel: () => panel.remove()
  });
  panel.append(form);
  host.append(panel);
  save.focus();
  return panel;
}

export function manualPanel(host = document.getElementById('vault'), brands = allBrands(), preset = {}) {
  host.hidden = false;
  const heading = make('h2', 'Add a watch by hand');
  heading.tabIndex = -1;
  const panel = make('div', undefined, 'vault-panel');
  const intro = make('p', 'For vintage, rare or unknown watches. Fill in only what you know, then press Save.');
  const { form } = watchForm({ era: 'unknown', ...preset, source: 'manual' }, {
    identity: true, brands,
    onSave(next) { saved(panel, store.add({ ...next, source: preset.source ?? 'manual' })); },
    onCancel: () => { host.replaceChildren(); host.hidden = true; }
  });
  panel.append(intro, form);
  host.replaceChildren(heading, panel);
  heading.focus();
}

function card(item, refresh, brands) {
  const li = make('li');
  const show = () => {
    const facts = [item.era === 'vintage' ? 'Vintage' : item.era === 'modern' ? 'Modern' : '',
      item.purchase_date && 'Got it ' + item.purchase_date, item.condition, item.box_papers,
      item.next_service && 'Next service ' + item.next_service].filter(Boolean);
    li.replaceChildren(make('h3', titleOf(item)));
    if (!item.catalogue_id) li.append(make('p', 'Added by hand', 'hint'));
    if (facts.length) li.append(make('p', facts.join(' · ')));
    if (item.notes) li.append(make('p', item.notes, 'hint'));
    const actions = make('div', undefined, 'vault-actions');
    actions.append(button('Edit', edit), button('Delete', confirm, 'quiet'));
    li.append(actions);
  };
  const edit = () => {
    const { form } = watchForm(item, {
      identity: !item.catalogue_id, brands, saveLabel: 'Save changes', editing: true,
      onSave(next) { refresh(store.update(next), 'Changes saved.'); },
      onCancel: show
    });
    li.replaceChildren(make('h3', 'Edit ' + titleOf(item)), form);
    form.querySelector('input, select')?.focus();
  };
  const confirm = () => {
    const ask = make('p', 'Delete ' + titleOf(item) + ' from My Collection? This cannot be undone unless you have a backup.');
    const actions = make('div', undefined, 'vault-actions');
    actions.append(button('Yes, delete', () => refresh(store.remove(item.id), 'Watch deleted.')), button('Keep it', show, 'quiet'));
    li.replaceChildren(ask, actions);
    actions.firstChild.focus();
  };
  show();
  return li;
}

export function showCollection(host = document.getElementById('vault'), brands = allBrands()) {
  host.hidden = false;
  const heading = make('h2', 'My Collection');
  heading.tabIndex = -1;
  const status = make('p', '', 'vault-status');
  status.setAttribute('role', 'status');
  const list = make('ul', undefined, 'results vault-list');
  list.setAttribute('aria-label', 'My watches');
  const count = make('p');
  const refresh = (state, message = '') => {
    setCount(state);
    count.textContent = state.watches.length ? 'You have ' + state.watches.length + (state.watches.length === 1 ? ' watch.' : ' watches.')
      : 'No watches yet. Search for one above, or add one by hand.';
    list.replaceChildren(...state.watches.map(item => card(item, refresh, brands)));
    status.textContent = [message, skippedNote(state)].filter(Boolean).join(' ');
  };
  const file = make('input');
  Object.assign(file, { type: 'file', accept: '.json,application/json', hidden: true });
  file.addEventListener('change', async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen) return;
    if (chosen.size > MAX_FILE) { status.textContent = 'Choose a backup file of 16 MB or less.'; return; }
    try {
      const { state, added, kept, skipped } = store.restore(await chosen.text());
      refresh(state, 'Restored ' + added + (added === 1 ? ' watch.' : ' watches.') + (kept ? ' ' + kept + ' already here were kept as they are.' : '') +
        (skipped.length ? ' ' + skipped.length + ' in the file could not be read and were skipped.' : ''));
    } catch (error) { status.textContent = error.message; }
  });
  const tools = make('div', undefined, 'vault-actions');
  tools.append(button('Download a backup', () => { try { const before = store.load(); const after = download(before, status); if (after !== before) refresh(after, status.textContent); } catch (error) { status.textContent = error.message; } }, 'primary'),
    button('Restore from a backup', () => file.click()), file);
  host.replaceChildren(heading, make('p', REMINDER, 'vault-note'), count, status, tools, list,
    button('Add a watch by hand', () => manualPanel(host, brands)));
  try { refresh(store.load()); } catch (error) { count.textContent = ''; status.textContent = error.message; tools.hidden = true; }
  heading.focus();
}
