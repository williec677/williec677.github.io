import { wishlistReceipt } from './vault-security-gate.js';
import * as vaultModule from '../assets/js/vault-store.js';
import { newId } from '../watch-search/collection-store.js';

const Vault = vaultModule.default ?? globalThis.VaultStore;
export const WISHLIST_KEY = 'mrtictoctalk:app-wishlist:v1';

const BACKUP_FORMAT = 'mrtictoctalk.app-wishlist';
const unreadable = 'Your wishlist could not be read. Changes have been paused to protect your saved watches.';
const changed = 'This watch changed in another tab. Close this editor and open the watch again.';

function validWatch(watch) {
  return typeof watch?.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(watch.id) &&
    (watch.catalogue_id === undefined || typeof watch.catalogue_id === 'string' &&
      /^[A-Za-z0-9_-]{1,200}$/.test(watch.catalogue_id)) &&
    typeof watch.brand === 'string' && watch.brand.length <= 120 &&
    typeof watch.model === 'string' && watch.model.trim().length > 0 && watch.model.length <= 160 &&
    typeof watch.reference === 'string' && watch.reference.length <= 120 &&
    (watch.target === null || Number.isSafeInteger(watch.target) && watch.target >= 0);
}

function validate(watches) {
  if (!Array.isArray(watches) || !watches.every(validWatch) ||
      new Set(watches.map(watch => watch.id)).size !== watches.length) throw Error(unreadable);
  return watches;
}

export const wishlistBackup = watches => JSON.stringify({ format: BACKUP_FORMAT, version: 1, watches }, null, 2);

export function readWishlistBackup(raw) {
  let data;
  try { data = JSON.parse(raw); }
  catch { return null; }
  if (data?.format !== BACKUP_FORMAT) return null;
  try {
    if (data.version !== 1) throw Error(unreadable);
    return validate(data.watches).map(({ id, brand, model, reference, target, catalogue_id }) =>
      ({ id, brand, model, reference, target, ...(catalogue_id && { catalogue_id }) }));
  } catch {
    throw Error('This Wishlist backup could not be read. Your saved watches are unchanged.');
  }
}

export function openWishlist() {
  function load(source = localStorage) {
    try {
      const raw = source.getItem(WISHLIST_KEY);
      return raw === null ? [] : validate(JSON.parse(raw));
    } catch {
      throw Error(unreadable);
    }
  }

  function write(change, storage) {
    return Vault.locked(WISHLIST_KEY, () => {
      const target = storage ?? localStorage;
      const watches = change(load(target));
      try {
        // A pending handoff belongs to this storage area only. Transfer
        // proof before replacing the array, even if the serializer trims it.
        const prior = target.getItem(WISHLIST_KEY);
        if (prior?.startsWith('\n')) {
          const key = 'mrtictoctalk:vault-disabling:v1';
          const marker = JSON.parse(target.getItem(key));
          const intent = marker?.intent;
          if (intent?.name === WISHLIST_KEY && intent.vacant && !intent.verified &&
              typeof marker.nonce === 'string' && prior.startsWith(wishlistReceipt(marker.nonce))) {
            intent.verified = 1;
            target.setItem(key, JSON.stringify(marker));
          }
        }
        target.setItem(WISHLIST_KEY, JSON.stringify(watches));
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
    load: () => load(),
    async save({ brand, model, reference, target, catalogue_id }, original) {
      const watch = { id: original?.id ?? newId(), brand: brand.trim(), model: model.trim(),
        reference: reference.trim(), target };
      if (!original && catalogue_id) watch.catalogue_id = catalogue_id;
      if (original?.catalogue_id && ['brand', 'model', 'reference'].every(key => watch[key] === original[key])) {
        watch.catalogue_id = original.catalogue_id;
      }
      if (!watch.model) throw Error('Enter the model or name of the watch.');
      if (!validWatch(watch)) throw Error('Check the watch details and target price.');
      return original ? edit(original, watch) : write(watches => [watch, ...watches]);
    },
    merge: (incoming, storage) => write(watches => {
      const existing = new Set(watches.map(watch => watch.id));
      return [...watches, ...validate(incoming).filter(watch => !existing.has(watch.id))];
    }, storage),
    remove: original => edit(original)
  };
}
