import { clearPhotoAfterIdentityEdit, savedPhoto } from './photos.js';
import { button, make, setCount } from './collection-actions.js';
export { setCount };
import { modelLabel } from './model.js';
import { backupText, dollars, dollarsToCents, has, KEY, longDate, MAX_FILE, moneyInput, needsBackup, openCollection, collectionNotice, parseBackup, summary, titleOf, today } from './collection-store.js';

const store = openCollection();
const isSealed = () => localStorage.getItem('mrtictoctalk:vault-sealed:v1') !== null;
const showSealed = el => { const a = make('a', "Open Collector's Vault"); a.href = '/app/'; el.replaceChildren('Your Vault is protected. Open the app to add or change watches. ', a); };
navigator.locks?.request?.('mrtictoctalk:vault-open', { mode: 'shared' }, () => new Promise(() => {})).catch(() => {});
let seq = 0;
const allBrands = () => [...(document.getElementById('brand')?.options ?? [])].slice(1).map(option => option.value);
const REMINDER = 'Your collection is saved only in this browser on this device. Clearing browser data or using private browsing erases it. Download a backup now and then.';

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
  if (value && ![...el.options].some(option => option.value === value)) el.add(new Option(value));
  el.value = value ?? '';
  return el;
}
const ERAS = [['Not sure', 'unknown'], ['Modern (made recently)', 'modern'], ['Vintage (older)', 'vintage']];
const CONDITION = [['Skip', ''], ['Like new'], ['Very good'], ['Good'], ['Worn'], ['Needs repair'], ['Not sure']];
const BOX = [['Skip', ''], ['Box and papers'], ['Box only'], ['Papers only'], ['Neither'], ['Not sure']];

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
  const price = field(more, 'Price you paid in US dollars', input('purchase', moneyInput(item.purchase)), 'Private. Stays on this device.');
  price.inputMode = 'decimal';
  const guess = field(more, 'What you think it is worth', input('estimate', moneyInput(item.estimate)), 'Your own guess. Private.');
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
  const originalValues = new FormData(form);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (isSealed()) { showSealed(status); return; }
    if (save.disabled) return;
    save.disabled = true;
    const next = { ...item };
    try {
      for (const [key, value] of new FormData(form)) {
        if (editing && originalValues.get(key) === value) continue;
        next[key] = key === 'purchase' || key === 'estimate' ? dollarsToCents(value) : value;
      }
      await onSave(next, status);
    } catch (error) {
      status.textContent = error.message;
      save.disabled = false;
    }
  });
  return { form, save };
}


async function download(state, status) {
  let link;
  try {
    const blob = new Blob([backupText(state, today())], { type: 'application/json' });
    link = make('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'my-collection-' + today() + '.json';
    document.body.append(link);
    link.click();
  } catch {
    if (status) status.textContent = 'The backup could not be made in this browser. Nothing was changed.';
    return false;
  } finally {
    link?.remove();
    if (link?.href) setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  if (status) status.textContent = ['Your backup is ready to download.', collectionNotice(state)].filter(Boolean).join(' ');
  return false;
}

function saved(panel, state) {
  setCount(state);
  document.dispatchEvent(new Event('collectionchange'));
  const done = make('p', 'Saved to My Collection. You have ' + state.watches.length +
    (state.watches.length === 1 ? ' watch.' : ' watches.'), 'vault-done');
  done.setAttribute('role', 'status');
  panel.replaceChildren(done);
  const status = make('p', '', 'vault-status');
  status.setAttribute('role', 'status');
  const warning = collectionNotice(state);
  if (warning) panel.append(make('p', warning, 'vault-note'));
  if (needsBackup(state)) {
    const reminder = make('p', REMINDER, 'vault-note');
    const exportButton = button('Download a backup', async () => {
      try {
        if (await download(store.load(), status)) {
          reminder.remove();
          exportButton.remove();
          status.tabIndex = -1;
          status.focus();
        }
      } catch (error) { status.textContent = error.message; }
    }, 'primary');
    panel.append(reminder, exportButton);
  }
  panel.append(button('See My Collection', () => showCollection()), status);
  done.tabIndex = -1;
  done.focus();
}

const asItem = value => value.maker ? { catalogue_id: value.id, brand: value.maker, model: modelLabel(value),
  reference: value.reference_number, era: value.historical ? 'vintage' : 'unknown', source: 'catalogue' } : value;

export function addPanel(host, item) {
  item = asItem(item);
  host.querySelector('.vault-panel')?.remove();
  const panel = make('div', undefined, 'vault-panel');
  let snapshot;
  try { snapshot = store.load(); } catch (error) {
    panel.append(make('p', error.message, 'vault-status'));
    host.append(panel);
    return;
  }
  if (snapshot.error) {
    panel.append(make('p', snapshot.error, 'vault-status'));
    host.append(panel);
    return;
  }
  const again = has(snapshot, item.catalogue_id);
  const { form, save } = watchForm(item, {
    ask: again ? 'Already in your collection. Add another?' : '', saveLabel: again ? 'Yes, add another' : 'Save',
    async onSave(next) { saved(panel, await store.add(next, snapshot.revision)); },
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
  let snapshot;
  try {
    snapshot = store.load();
    if (snapshot.error) throw Error(snapshot.error);
  } catch (error) {
    host.replaceChildren(heading, make('p', error.message, 'vault-status'));
    heading.focus();
    return;
  }
  const { form } = watchForm({ era: 'unknown', ...preset, source: 'manual' }, {
    identity: true, brands,
    async onSave(next) { saved(panel, await store.add({ ...next, source: preset.source ?? 'manual' }, snapshot.revision)); },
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

export const MINE = 'Added by you. Not verified against manufacturer information.';
const mine = item => item.catalogue_id ? [] : [make('p', MINE, 'hint vault-mine')];
const ERA = { vintage: 'Vintage (older)', modern: 'Modern (made recently)' };

function watchView(host, item, brands, back, revision) {
  const heading = make('h2', titleOf(item));
  heading.tabIndex = -1;
  const rows = [['Brand', item.brand], ['Model', item.model], ['Reference number', item.reference],
    ['Age', ERA[item.era] ?? 'Not sure'], ['Date you got it', longDate(item.purchase_date)],
    ['Price you paid', item.purchase != null && dollars(item.purchase)], ['Your own estimate', item.estimate != null && dollars(item.estimate)],
    ['Condition', item.condition], ['Box and papers', item.box_papers], ['Last service', longDate(item.last_service)],
    ['Next service', longDate(item.next_service)], ['Notes', item.notes],
    ['Date of estimate', longDate(item.vault?.estimateDate)], ['Warranty expiration', longDate(item.vault?.warrantyDate)],
    ['Original watch name', item.vault?.legacyName],
    ['Earlier ownership expenses', item.vault?.legacyExpenses ? dollars(item.vault.legacyExpenses) : '']];
  const facts = make('dl', undefined, 'vault-facts');
  for (const [label, value] of rows) if (value) facts.append(make('dt', label), make('dd', value));
  for (const service of item.vault?.services ?? []) {
    const detail = [longDate(service.date), dollars(service.cost), service.description, longDate(service.nextDate)].filter(Boolean).join(' · ');
    facts.append(make('dt', 'Service record'), make('dd', detail));
  }
  const actions = make('div', undefined, 'vault-actions');
  const edit = () => editWatch(host, item, revision, brands, back, () => watchView(host, item, brands, back, revision));
  const confirm = () => {
    activeList = undefined;
    const ask = make('p', 'Delete ' + titleOf(item) + ' from My Collection? This cannot be undone unless you have a backup.', 'vault-title');
    const sure = make('div', undefined, 'vault-actions');
    const status = make('p', '', 'vault-status');
    status.setAttribute('role', 'status');
    const remove = button('Yes, delete', async () => {
      if (isSealed()) { showSealed(status); return; }
      remove.disabled = true;
      try { back(await store.remove(item.id, revision), 'Watch deleted.'); }
      catch (error) { status.textContent = error.message; remove.disabled = false; }
    });
    sure.append(remove, button('Keep it', () => watchView(host, item, brands, back, revision), 'quiet'), status);
    actions.replaceWith(ask, sure);
    sure.firstChild.focus();
  };
  actions.append(button('Edit', edit), button('Delete', confirm, 'quiet'));
  host.replaceChildren(button('Back to My Collection', () => back(), 'quiet'), heading, savedPhoto(item, 160, true), ...mine(item), facts, actions);
  activeList = () => {
    if (!heading.isConnected) return;
    try {
      const state = store.load();
      if (state.revision === revision) return;
      const updated = state.watches.find(watch => watch.id === item.id);
      if (updated) watchView(host, updated, brands, back, state.revision);
      else back();
    } catch { back(); }
  };
  heading.focus();
}

export function editWatch(host, item, revision, brands, back, onCancel) {
  activeList = undefined;
  const { form } = watchForm(item, {
    identity: !item.catalogue_id, brands, saveLabel: 'Save changes', editing: true,
    async onSave(next) {
      clearPhotoAfterIdentityEdit(next, item);
      const state = await store.update(next, revision);
      if (back) back(state, 'Changes saved.');
      else saved(host, state);
    },
    onCancel: onCancel ?? (() => host.remove())
  });
  host.replaceChildren(make('h2', 'Edit ' + titleOf(item)), savedPhoto(item, 128, true), form);
  form.querySelector('input, select')?.focus();
  return form;
}

function line(label, value, hint) {
  const row = make('div', undefined, 'vault-stat');
  row.append(make('span', label), make('strong', value));
  if (hint) row.append(make('span', hint, 'hint'));
  return row;
}

export function showCollection(host = document.getElementById('vault'), brands = allBrands(), message = '') {
  host.hidden = false;
  const heading = make('h2', 'My Collection');
  heading.tabIndex = -1;
  const status = make('p', '', 'vault-status');
  status.setAttribute('role', 'status');
  const add = button('Add a Watch', () => { if (isSealed()) { showSealed(status); return; } manualPanel(host, brands, {}, true); }, 'primary vault-add');
  const body = make('div');
  const back = (state, note = '') => {
    if (state) document.dispatchEvent(new Event('collectionchange'));
    showCollection(host, brands, note);
  };
  let snapshot;
  let importing = false;
  const reminder = make('p', REMINDER, 'vault-note');
  const refresh = (state, note = '') => {
    setCount(state);
    snapshot = state;
    reminder.hidden = !needsBackup(state);
    if (isSealed()) showSealed(status); else status.textContent = [note, collectionNotice(state)].filter(Boolean).join(' ');
    tools.hidden = false;
    add.hidden = downloadButton.disabled = !!state.error;
    updateImportButtons();
    if (state.error) { body.replaceChildren(); return; }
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
      li.append(savedPhoto(item, 64), button(titleOf(item), () => watchView(host, item, brands, back, state.revision), 'vault-watch'), ...mine(item));
      list.append(li);
    }
    body.replaceChildren(make('p', 'Prices are only what you typed. They stay private on this device.', 'hint'), stats,
      make('h3', 'Service reminders'), service, make('h3', 'My Watches'), list);
  };
  const file = make('input');
  Object.assign(file, { type: 'file', accept: '.json,application/json', hidden: true });

  const hasKey = k => {
    try {
      const v = JSON.parse(localStorage.getItem(k) || 'null');
      return Array.isArray(v) ? v.length > 0 : !!(v && ((v.watches?.length) || (v.wear && Object.keys(v.wear).length) || (v.serials && Object.keys(v.serials).length)));
    } catch { return true; }
  };
  const filled = s => s.watches.length || s.error || hasKey('mrtictoctalk:app-wishlist:v1') || hasKey('mrtictoctalk:vault-extras:v1');
  const filledMsg = 'This page can import only into an empty Vault. Nothing was changed. Keep your backup file.';
  const mediaMsg = 'This backup includes photos or wear records that this page cannot import. Nothing was changed. Keep your backup file.';
  let revision;
  file.addEventListener('change', async () => {
    const chosen = file.files[0];
    file.value = '';
    if (!chosen || importing) return;
    if (isSealed()) { showSealed(status); return; }
    if (filled(store.load())) { status.textContent = filledMsg; return; }
    if (chosen.size > MAX_FILE) { status.textContent = 'Choose a backup file of 16 MB or less.'; return; }
    importing = replaceButton.disabled = true;
    try {
      const raw = await chosen.text().catch(() => '');
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object' && ('vault_photos' in obj || 'vault_extras' in obj)) {
        status.textContent = mediaMsg;
        return;
      }
      const incoming = parseBackup(raw);
      if (isSealed()) { showSealed(status); return; }
      if (filled(store.load())) { status.textContent = filledMsg; return; }
      const state = await store.restore(incoming, 'replace', revision);
      document.dispatchEvent(new Event('collectionchange'));
      refresh(state, 'Collection restored.');
    } catch (error) { status.textContent = error.message; }
    finally { importing = false; updateImportButtons(); }
  });
  const downloadButton = button('Download a backup', async () => {
    try {
      const updated = await download(store.load(), status);
      if (updated) refresh(updated, 'Your backup is ready to download.');
    } catch (error) { status.textContent = error.message; }
  }, 'quiet');
  const replaceButton = button('Restore from a backup', () => {
    if (importing) return;
    if (isSealed()) { showSealed(status); return; }
    if (filled(store.load())) { status.textContent = filledMsg; return; }
    revision = snapshot.revision;
    file.click();
  }, 'quiet');
  const updateImportButtons = () => { replaceButton.disabled = importing; };
  const tools = make('div', undefined, 'vault-actions');
  tools.append(downloadButton, replaceButton, file);
  host.replaceChildren(heading, add, status, body, reminder, tools);
  const reload = (note = '') => {
    try {
      const latest = store.load();
      if (tools.hidden || snapshot?.revision !== latest.revision || snapshot?.backed_up_on !== latest.backed_up_on) refresh(latest, note);
    }
    catch (error) { status.textContent = error.message; tools.hidden = add.hidden = true; }
  };
  activeList = () => { if (heading.isConnected) reload(); };
  reload(message);
  heading.focus();
}

let activeList;
export function refreshCollection() {
  activeList?.();
}
