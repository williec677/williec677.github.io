import * as vaultModule from '../assets/js/vault-store.js';
import { newId } from '../watch-search/collection-store.js';

const Vault = vaultModule.default ?? globalThis.VaultStore;
export const WISHLIST_KEY = 'mrtictoctalk:app-wishlist:v1';

const unreadable = 'Your wishlist could not be read. Changes have been paused to protect your saved watches.';
const changed = 'This watch changed in another tab. Close this editor and open the watch again.';

function validWatch(watch) {
  return typeof watch?.id === 'string' && watch.id.length > 0 &&
    typeof watch.brand === 'string' && watch.brand.length <= 120 &&
    typeof watch.model === 'string' && watch.model.trim().length > 0 && watch.model.length <= 160 &&
    typeof watch.reference === 'string' && watch.reference.length <= 120 &&
    Number.isSafeInteger(watch.target) && watch.target >= 0;
}

export function openWishlist() {
  function load() {
    try {
      const raw = localStorage.getItem(WISHLIST_KEY);
      const watches = raw === null ? [] : JSON.parse(raw);
      if (!Array.isArray(watches) || !watches.every(validWatch) ||
          new Set(watches.map(watch => watch.id)).size !== watches.length) throw Error(unreadable);
      return watches;
    } catch {
      throw Error(unreadable);
    }
  }

  function write(change) {
    return Vault.locked(WISHLIST_KEY, () => {
      const watches = change(load());
      try {
        localStorage.setItem(WISHLIST_KEY, JSON.stringify(watches));
      } catch {
        throw Error('Your wishlist could not be saved. Check that browser storage is available and try again.');
      }
      return watches;
    });
  }

  function edit(original, replacement) {
    return write(watches => {
      const index = watches.findIndex(watch => watch.id === original.id);
      if (index === -1 || JSON.stringify(watches[index]) !== JSON.stringify(original)) throw Error(changed);
      watches.splice(index, 1, ...(replacement ? [replacement] : []));
      return watches;
    });
  }

  return {
    load,
    async save({ brand, model, reference, target }, original) {
      const watch = { id: original?.id ?? newId(), brand: brand.trim(), model: model.trim(),
        reference: reference.trim(), target };
      if (!watch.model) throw Error('Enter the model or name of the watch.');
      if (target == null) throw Error('Enter a target price.');
      if (!validWatch(watch)) throw Error('Check the watch details and target price.');
      return original ? edit(original, watch) : write(watches => [watch, ...watches]);
    },
    remove: original => edit(original)
  };
}
