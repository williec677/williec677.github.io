import { modelLabel } from './model.mjs';
import { backupText, dollars, dollarsToCents, has, longDate, MAX_FILE, needsBackup, openCollection, skippedNote, summary, titleOf, today } from './collection-store.mjs';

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
  field(more, 'Last service date', input('last_service', item.last_service, 'date'));
  field(more, 'Next service date', input('next_service', item.next_service, 'date'), 'We remind you when it is close.');
  const notes = make('textarea');
  notes.name = 'notes';
  notes.value = item.notes ?? '';
  notes.maxLength = 5000;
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
export function setCount(state) {
  try { state ??= store.load(); } catch { return; }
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

export function manualPanel(host = document.getElementById('vault'), brands = allBrands(), preset = {}, fromDashboard = false) {
  host.hidden = false;
  const heading = make('h2', fromDashboard ? 'Add a Watch' : 'Add a watch by hand');
  heading.tabIndex = -1;
  const panel = make('div', undefined, 'vault-panel');
  const intro = make('p', 'Fill in only what you know, then press Save. Vintage, rare and unknown watches are fine.');
  const { form } = watchForm({ era: 'unknown', ...preset, source: 'manual' }, {
    identity: true, brands,
    onSave(next) { saved(panel, store.add({ ...next, source: preset.source ?? 'manual' })); },
    onCancel: () => fromDashboard ? showCollection(host, brands) : (host.replaceChildren(), host.hidden = true)
  });
  panel.append(intro);
  const query = document.getElementById('query');
  if (fromDashboard && query) panel.append(make('p', 'Know the model or number? You can search for it instead.', 'hint'),
    button('Search for it instead', () => { host.replaceChildren(); host.hidden = true; query.focus(); }, 'quiet'));
  panel.append(form);
  host.replaceChildren(heading, panel);
  heading.focus();
}

// Watches typed in by the owner say so plainly.
export const MINE = 'Added by you. Not verified against manufacturer information.';
const mine = item => item.catalogue_id ? [] : [make('p', MINE, 'hint vault-mine')];
const ERA = { vintage: 'Vintage (older)', modern: 'Modern (made recently)' };

// One watch, with every detail the owner saved. Edit and Delete live here, not on the dashboard.
function watchView(host, item, brands, back) {
  const heading = make('h2', titleOf(item));
  heading.tabIndex = -1;
  const rows = [['Brand', item.brand], ['Model', item.model], ['Reference number', item.reference],
    ['Age', ERA[item.era] ?? 'Not sure'], ['Date you got it', longDate(item.purchase_date)],
    ['Price you paid', item.purchase != null && dollars(item.purchase)], ['Your own estimate', item.estimate != null && dollars(item.estimate)],
    ['Condition', item.condition], ['Box and papers', item.box_papers], ['Last service', longDate(item.last_service)],
    ['Next service', longDate(item.next_service)], ['Notes', item.notes]];
  const facts = make('dl', undefined, 'vault-facts');
  for (const [label, value] of rows) if (value) facts.append(make('dt', label), make('dd', value));
  const actions = make('div', undefined, 'vault-actions');
  const edit = () => {
    const { form } = watchForm(item, {
      identity: !item.catalogue_id, brands, saveLabel: 'Save changes', editing: true,
      onSave(next) { back(store.update(next), 'Changes saved.'); },
      onCancel: () => watchView(host, item, brands, back)
    });
    host.replaceChildren(make('h2', 'Edit ' + titleOf(item)), form);
    form.querySelector('input, select')?.focus();
  };
  const confirm = () => {
    const ask = make('p', 'Delete ' + titleOf(item) + ' from My Collection? This cannot be undone unless you have a backup.', 'vault-title');
    const sure = make('div', undefined, 'vault-actions');
    sure.append(button('Yes, delete', () => back(store.remove(item.id), 'Watch deleted.')), button('Keep it', () => watchView(host, item, brands, back), 'quiet'));
    actions.replaceWith(ask, sure);
    sure.firstChild.focus();
  };
  actions.append(button('Edit', edit), button('Delete', confirm, 'quiet'));
  host.replaceChildren(button('Back to My Collection', () => back(), 'quiet'), heading, ...mine(item), facts, actions);
  heading.focus();
}

function line(label, value, hint) {
  const row = make('div', undefined, 'vault-stat');
  row.append(make('span', label), make('strong', value));
  if (hint) row.append(make('span', hint, 'hint'));
  return row;
}

// The dashboard: My Watches, how many, what was paid, the owner's own estimate, services due and one Add a Watch button.
export function showCollection(host = document.getElementById('vault'), brands = allBrands(), message = '') {
  host.hidden = false;
  const heading = make('h2', 'My Collection');
  heading.tabIndex = -1;
  const status = make('p', '', 'vault-status');
  status.setAttribute('role', 'status');
  const add = button('Add a Watch', () => manualPanel(host, brands, {}, true), 'primary vault-add');
  const body = make('div');
  const back = (state, note = '') => showCollection(host, brands, note);
  const refresh = (state, note = '') => {
    setCount(state);
    status.textContent = [note, skippedNote(state)].filter(Boolean).join(' ');
    if (!state.watches.length) {
      body.replaceChildren(make('p', 'You have no watches saved yet. Tap Add a Watch to save your first one.', 'vault-title'));
      return;
    }
    const sum = summary(state);
    const part = total => total.of && total.of < sum.count ? 'From ' + total.of + ' of ' + sum.count + ' watches.' : '';
    const stats = make('div', undefined, 'vault-stats');
    stats.append(line('Watches', String(sum.count)), line('Total you paid', dollars(sum.paid.cents), part(sum.paid)),
      line('Your own estimate', dollars(sum.estimate.cents), part(sum.estimate)));
    const service = make('ul', undefined, 'vault-due');
    service.append(...(sum.due.length ? sum.due.map(({ item, date, late }) =>
      make('li', titleOf(item) + ': ' + (late ? 'service was due ' : 'service due ') + longDate(date), late ? 'late' : ''))
      : [make('li', 'Nothing due')]));
    const list = make('ul', undefined, 'vault-list');
    list.setAttribute('aria-label', 'My Watches');
    for (const item of state.watches) {
      const li = make('li');
      li.append(button(titleOf(item), () => watchView(host, item, brands, back), 'vault-watch'), ...mine(item));
      list.append(li);
    }
    body.replaceChildren(make('p', 'Prices are only what you typed. They stay private on this device.', 'hint'), stats,
      make('h3', 'Service reminders'), service, make('h3', 'My Watches'), list);
  };
  const file = make('input');
  Object.assign(file, { type: 'file', accept: '.json,application/json', hidden: true });
  file.addEventListener('change', async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen) return;
    if (chosen.size > MAX_FILE) { status.textContent = 'Choose a backup file of 16 MB or less.'; return; }
    try {
      const { state, added, kept, aside } = store.restore(await chosen.text());
      refresh(state, 'Restored ' + added + (added === 1 ? ' watch.' : ' watches.') + (kept ? ' ' + kept + ' already here were kept as they are.' : '') +
        (aside ? ' ' + aside + (aside === 1 ? ' watch' : ' watches') + ' in the file could not be read. ' + (aside === 1 ? 'It is' : 'They are') + ' kept aside unchanged and included in your backups.' : ''));
    } catch (error) { status.textContent = error.message; }
  });
  const tools = make('div', undefined, 'vault-actions');
  tools.append(button('Download a backup', () => { try { const before = store.load(); const after = download(before, status); if (after !== before) refresh(after, status.textContent); } catch (error) { status.textContent = error.message; } }, 'quiet'),
    button('Restore from a backup', () => file.click(), 'quiet'), file);
  host.replaceChildren(heading, add, status, body, make('p', REMINDER, 'vault-note'), tools);
  try { refresh(store.load(), message); } catch (error) { status.textContent = error.message; tools.hidden = add.hidden = true; }
  heading.focus();
}
