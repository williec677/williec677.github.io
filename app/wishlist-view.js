// vault-app-file-version:54
import { targetHits } from './prices.mjs';
import { caption } from './discovery.js';
import { dollarsToCents, moneyInput } from '../watch-search/collection-store.js';
import { button, make } from '../watch-search/collection-actions.js';
import { formatValue } from './values.mjs';
import { openWishlist, WISHLIST_KEY } from './wishlist.mjs';

const byId = id => document.getElementById(id);
const nameOf = watch => [watch.brand, watch.model].filter(Boolean).join(' ');

export function setupWishlist({ priceFor, status, showDialog, closeDialog, requestClose, photoOf, shoppingLink, startSearch, compare, moveToCollection }) {
  const store = openWishlist();
  const list = byId('wanted-watches');
  const add = byId('add-wanted');
  const manual = byId('manual-wanted');
  const empty = byId('empty-wishlist');
  const panelError = byId('wishlist-error');
  const dialog = byId('wanted-dialog');
  const title = byId('wanted-title');
  const form = byId('wanted-form');
  const confirm = byId('wanted-confirm');
  const remove = byId('remove-wanted');
  let original, busy = false;

  function render(watches) {
    const focused = list.contains(document.activeElement) && document.activeElement.dataset.wanted;
    list.replaceChildren(...watches.map(watch => {
      const row = make('li', undefined, 'card wanted-card');
      const edit = button('', () => open(watch));
      edit.dataset.wanted = watch.id;
      edit.setAttribute('aria-label', 'Edit ' + nameOf(watch) + (watch.reference ? ' ' + watch.reference : ''));
      const heading = make('span', undefined, 'wanted-heading');
      heading.append(make('strong', caption(nameOf(watch))), make('span', 'Edit', 'wanted-edit'));
      const copy = make('span', undefined, 'wanted-copy');
      copy.append(heading);
      edit.append(photoOf(watch), copy);
      if (watch.reference) copy.append(make('span', caption(watch.reference), 'reference'));
      if (watch.target === null) copy.append(make('span', 'No target set', 'reference'));
      else copy.append(make('span', 'Target price', 'reference'),
        make('span', formatValue(watch.target), 'watch-value'));
      if (watch.target !== null) {
        const hits = targetHits(priceFor(watch), watch.target);
        if (hits.length) {
          copy.append(make('strong', 'At or below target', 'target-hit'));
          for (const hit of hits) copy.append(make('span', hit, 'target-hit'));
        }
      }
      row.append(edit, shoppingLink(watch));
      if (moveToCollection) {
        const move = button('Move to Collection', () => moveToCollection(watch, move), 'secondary card-move');
        move.setAttribute('aria-label', 'Move ' + nameOf(watch) + (watch.reference ? ' ' + watch.reference : '') + ' to Collection');
        row.append(move);
      }
      if (compare) {
        const shortcut = button('Compare', () => compare(watch), 'secondary card-compare');
        shortcut.setAttribute('aria-label', 'Compare ' + nameOf(watch) + (watch.reference ? ' ' + watch.reference : ''));
        row.append(shortcut);
      }
      return row;
    }));
    if (focused) focusWatch(focused);
  }

  function focusWatch(id) {
    const control = [...list.querySelectorAll('button')].find(button => button.dataset.wanted === id);
    (control ?? (add.hidden ? byId('wishlist-title') : add)).focus();
  }

  function load() {
    try {
      const watches = store.load();
      add.hidden = manual.hidden = false;
      empty.hidden = watches.length > 0;
      panelError.hidden = true;
      render(watches);
    } catch (error) {
      add.hidden = manual.hidden = empty.hidden = true;
      panelError.textContent = error.message;
      panelError.hidden = false;
      render([]);
    }
  }

  function setConfirm(active) {
    form.hidden = active;
    confirm.hidden = !active;
    title.textContent = active ? 'Remove this watch?' : original ? 'Edit wishlist watch' : 'Add to Wishlist';
    byId('wanted-error').hidden = true;
  }

  function open(watch) {
    original = watch;
    for (const field of ['brand', 'model', 'reference']) form.elements[field].value = watch?.[field] ?? '';
    form.elements.target.value = moneyInput(watch?.target);
    remove.hidden = !watch;
    const moveInDialog = byId('move-wanted');
    if (moveInDialog) moveInDialog.hidden = !watch || !moveToCollection;
    setConfirm(false);
    status('');
    showDialog(dialog, form, () => busy);
  }

  async function submit(action, notice, focusId) {
    if (busy) return;
    const controls = dialog.querySelectorAll('button, input, textarea');
    busy = true;
    controls.forEach(control => { control.disabled = true; });
    try {
      await action();
      closeDialog();
      load();
      focusWatch(focusId);
      status(notice);
    } catch (error) {
      const alert = byId('wanted-error');
      alert.textContent = error.message;
      alert.hidden = false;
    } finally {
      controls.forEach(control => { control.disabled = false; });
      busy = false;
    }
  }

  byId('move-wanted')?.addEventListener('click', () => {
    if (!original || !moveToCollection || busy) return;
    const watch = original;
    closeDialog();
    moveToCollection(watch);
  });
  add.addEventListener('click', startSearch);
  manual.addEventListener('click', () => open());
  byId('cancel-wanted').addEventListener('click', requestClose);
  remove.addEventListener('click', () => {
    byId('wanted-remove-name').textContent = caption(nameOf(original));
    setConfirm(true);
    byId('keep-wanted').focus();
  });
  byId('keep-wanted').addEventListener('click', () => {
    setConfirm(false);
    remove.focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const { brand, model, reference, target } = form.elements;
    submit(() => store.save({ brand: brand.value, model: model.value, reference: reference.value,
      target: dollarsToCents(target.value) }, original), original ? 'Wishlist updated.' : 'Watch added to Wishlist.', original?.id);
  });
  confirm.addEventListener('submit', event => {
    event.preventDefault();
    submit(() => store.remove(original), 'Watch removed from Wishlist.');
  });
  window.addEventListener('storage', event => { if (event.key === WISHLIST_KEY || event.key === null) load(); });
  load();
  return { reload: load, open, remove: async watch => { await store.remove(watch); load(); },
    quickAdd: async item => { const [watch] = await store.save({ ...item, target: null }); load(); return watch; }, editing: () => dialog.open };
}
