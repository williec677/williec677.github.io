// vault-app-file-version:55
// Phase 2 (Dec 26, 2026): archive records, Wishlist to Collection moves, value categories and status text.
// Archive state lives in the app preferences (mrtictoctalk:app-prefs:v1, key "archived"), so watch records keep
// their exact existing shape, and the archive travels inside Full Vault bundles with the other preferences.

export const ARCHIVE_REASONS = Object.freeze(['sold', 'traded', 'gifted', 'other']);
const ID = /^[A-Za-z0-9_-]{1,128}$/;

const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// Returns a clean { [watchId]: { reason, archived_on } } map. Unreadable entries are ignored, never thrown.
export function readArchive(prefs) {
  const raw = plain(prefs) ? prefs.archived : null;
  if (!plain(raw)) return {};
  const out = Object.create(null);
  for (const [id, info] of Object.entries(raw)) {
    if (!ID.test(id)) continue;
    const entry = plain(info) ? info : {};
    out[id] = {
      reason: ARCHIVE_REASONS.includes(entry.reason) ? entry.reason : 'other',
      archived_on: typeof entry.archived_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(entry.archived_on) ? entry.archived_on : ''
    };
  }
  return { ...out };
}

export function archiveWatch(archive, id, { reason = 'other', archived_on = '' } = {}) {
  if (!ID.test(String(id))) throw Error('This watch could not be archived.');
  return { ...readArchive({ archived: archive }), [id]: {
    reason: ARCHIVE_REASONS.includes(reason) ? reason : 'other', archived_on
  } };
}

export function unarchiveWatch(archive, id) {
  const next = { ...readArchive({ archived: archive }) };
  delete next[id];
  return next;
}

// Drops archive entries whose watch no longer exists (for example after a delete or a replace import).
export function pruneArchive(archive, watches) {
  const ids = new Set((watches ?? []).map(watch => watch.id));
  return Object.fromEntries(Object.entries(readArchive({ archived: archive })).filter(([id]) => ids.has(id)));
}

export function splitArchive(watches, archive) {
  const map = readArchive({ archived: archive });
  const active = [], archived = [];
  for (const watch of watches ?? []) (Object.hasOwn(map, watch.id) ? archived : active).push(watch);
  return { active, archived };
}

export const reasonLabel = reason => ({ sold: 'Sold', traded: 'Traded', gifted: 'Gifted', other: 'Archived' })[reason] ?? 'Archived';

function cleanEvents(events) {
  const unique = new Map();
  for (const e of events) {
    if (!plain(e) || !['active', 'archived'].includes(e.status) || typeof e.at !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(e.at) || !Number.isFinite(Date.parse(e.at))) continue;
    const event = { status: e.status, at: new Date(e.at).toISOString() };
    if (event.at.slice(0, 19) !== e.at.slice(0, 19)) continue;
    if (e.reason !== undefined) {
      if (!ARCHIVE_REASONS.includes(e.reason)) continue;
      event.reason = e.reason;
    }
    if (e.archived_on !== undefined) {
      if (typeof e.archived_on !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(e.archived_on) ||
          !Number.isFinite(Date.parse(e.archived_on)) || new Date(e.archived_on).toISOString().slice(0, 10) !== e.archived_on) continue;
      event.archived_on = e.archived_on;
    }
    unique.set(JSON.stringify(event), event);
  }
  return [...unique.values()].sort((a, b) => a.at.localeCompare(b.at)).slice(-50);
}

export function readArchiveHistory(prefs) {
  const raw = prefs?.archive_status_history;
  const entries = [];
  if (plain(raw)) for (const [id, events] of Object.entries(raw)) {
    if (!ID.test(id) || !Array.isArray(events)) continue;
    const valid = cleanEvents(events);
    if (valid.length) entries.push([id, valid]);
  }
  return Object.fromEntries(entries);
}

export function recordArchiveEvent(history, id, event) {
  const next = readArchiveHistory({ archive_status_history: history });
  if (typeof id !== 'string' || !ID.test(id)) return next;
  const events = cleanEvents([...(Object.hasOwn(next, id) ? next[id] : []), event]);
  return events.length ? { ...next, [id]: events } : next;
}

export function latestArchiveEvent(history, id) {
  return typeof id === 'string' && ID.test(id) && Array.isArray(history?.[id]) ? cleanEvents(history[id]).at(-1) : undefined;
}

function decision(entry, event) {
  if (!event) return entry ? { entry, day: entry.archived_on } : null;
  return { at: event.at, entry: event.status === 'active' ? null : {
    reason: event.reason ?? entry?.reason ?? 'other',
    archived_on: event.archived_on ?? entry?.archived_on ?? event.at.slice(0, 10)
  } };
}

export function mergeArchiveMaps(existingArchive, incomingArchive, {
  mode = 'merge', currentHistory = {}, incomingHistory = {}, sharedIds,
  currentLegacy = {}, incomingLegacy = {}
} = {}) {
  const cur = readArchive({ archived: existingArchive });
  const inc = readArchive({ archived: incomingArchive });
  const classificationChanges = [], archiveConflicts = [], legacyIds = [];
  if (mode === 'replace' || mode === 'empty') {
    const total = Object.keys(inc).length;
    return { merged: inc, archivedImported: total, archivedPreserved: 0, archivedTotal: total, archiveConflicts, classificationChanges };
  }
  const merged = Object.create(null);
  let archivedImported = 0, archivedPreserved = 0;
  const ids = new Set([...Object.keys(cur), ...Object.keys(inc), ...Object.keys(currentHistory), ...Object.keys(incomingHistory)]);
  for (const id of ids) {
    const a = Object.hasOwn(cur, id) ? cur[id] : null;
    const b = Object.hasOwn(inc, id) ? inc[id] : null;
    const localEvent = latestArchiveEvent(currentHistory, id);
    const remoteEvent = latestArchiveEvent(incomingHistory, id);
    // A timestamp retained for audit after a mixed-precision conflict is not a local decision.
    const local = decision(a, a && currentLegacy?.[id] === localEvent?.at ? null : localEvent);
    const remote = decision(b, b && incomingLegacy?.[id] === remoteEvent?.at ? null : remoteEvent);
    let takeIncoming = Boolean(remote);
    const mixedPrecision = Boolean(local && remote && Boolean(local.at) !== Boolean(remote.at));
    if (local && remote) {
      if (local.at && remote.at) takeIncoming = remote.at > local.at;
      else if (mixedPrecision) takeIncoming = false;
      else if (local.day !== remote.day) takeIncoming = remote.day > local.day;
      else takeIncoming = !sameArchive(a, b);
    }
    const chosen = takeIncoming ? remote : local;
    const resolved = chosen?.entry;
    if (resolved && !chosen.at && (localEvent || remoteEvent)) legacyIds.push(id);
    if (resolved) {
      merged[id] = resolved;
      if (takeIncoming) archivedImported++;
      else archivedPreserved++;
    }
    const resolution = takeIncoming ? 'incoming' : 'existing';
    const classificationDiffers = Boolean(local?.entry) !== Boolean(remote?.entry) && (!sharedIds || sharedIds.has(id));
    const detailsDiffer = local?.entry && remote?.entry && !sameArchive(local.entry, remote.entry);
    if (!classificationDiffers && !detailsDiffer) continue;
    if (classificationDiffers) {
      classificationChanges.push({ id, before: local?.entry ? 'archived' : 'active', incoming: remote?.entry ? 'archived' : 'active',
        result: resolved ? 'archived' : 'active', decidedBy: takeIncoming ? 'incoming' : 'current' });
    }
    archiveConflicts.push({ id, existing: local?.entry ?? null, incoming: remote?.entry ?? null, resolved, resolution, mixedPrecision });
  }
  return { merged: { ...merged }, legacyIds, archivedImported, archivedPreserved, archivedTotal: Object.keys(merged).length, archiveConflicts, classificationChanges };
}

function sameArchive(a, b) {
  return a.reason === b.reason && a.archived_on === b.archived_on;
}

export function mergePreferences(existingPrefs, incomingPrefs, { mode = 'merge', sharedIds } = {}) {
  const cur = mode === 'merge' && plain(existingPrefs) ? existingPrefs : {};
  const inc = plain(incomingPrefs) ? incomingPrefs : {};
  const currentHistory = readArchiveHistory(cur), incomingHistory = readArchiveHistory(inc);
  const archive = mergeArchiveMaps(cur.archived, inc.archived, {
    mode, currentHistory, incomingHistory, sharedIds,
    currentLegacy: cur.archive_legacy_kept, incomingLegacy: inc.archive_legacy_kept
  });
  const base = { ...inc, ...cur };
  if (Object.keys(archive.merged).length || plain(cur.archived) || plain(inc.archived)) base.archived = archive.merged;
  else delete base.archived;
  if (Object.hasOwn(base, 'archive_status_history')) {
    const history = { ...incomingHistory };
    for (const [id, events] of Object.entries(currentHistory)) {
      history[id] = cleanEvents([...(Object.hasOwn(history, id) ? history[id] : []), ...events]);
    }
    base.archive_status_history = history;
  }
  // Preserve the union without promoting a rejected timestamp on the next merge.
  // Empty restores carry the original markers unchanged.
  if (mode === 'merge') {
    if (archive.legacyIds.length) {
      base.archive_legacy_kept = Object.fromEntries(archive.legacyIds.map(id =>
        [id, base.archive_status_history[id].at(-1).at]));
    } else delete base.archive_legacy_kept;
  }
  return { prefs: base, archive };
}

// Builds the collection record for a Wishlist watch, keeping its identity details and catalogue link.
export function collectionItemFromWishlist(wish) {
  if (!wish || typeof wish.model !== 'string' || !wish.model.trim()) throw Error('This Wishlist watch could not be read.');
  const item = {
    brand: typeof wish.brand === 'string' ? wish.brand : '',
    model: wish.model,
    reference: typeof wish.reference === 'string' ? wish.reference : ''
  };
  if (typeof wish.catalogue_id === 'string' && wish.catalogue_id) {
    item.catalogue_id = wish.catalogue_id;
    item.source = 'catalogue';
    item.era = 'modern';
  } else {
    item.source = 'manual';
  }
  return item;
}

// Moves one Wishlist watch into the collection. If removing it from the Wishlist fails, the new collection
// record is removed again, so the watch is never left in both places or lost from both.
export async function moveWishlistToCollection({ wish, db, wishlist, confirmDuplicate = () => true }) {
  const item = collectionItemFromWishlist(wish);
  const before = db.load();
  if (before.error) throw Error(before.error);
  const duplicate = before.watches.some(saved => item.catalogue_id ? saved.catalogue_id === item.catalogue_id
    : saved.brand === item.brand && saved.model === item.model && saved.reference === item.reference);
  if (duplicate && !confirmDuplicate()) return { cancelled: true };
  const added = await db.add(item, before.revision);
  const known = new Set(before.watches.map(watch => watch.id));
  const watch = added.watches.find(entry => !known.has(entry.id)) ?? added.watches.at(-1);
  try {
    await wishlist.remove(wish);
  } catch (error) {
    // Roll back the collection record that was just added. The rollback result is checked, never assumed:
    // a failed rollback must not be reported as "Nothing was changed".
    let rollbackError = null;
    try {
      const current = db.load();
      if (current.error) throw Error(current.error);
      if (current.watches.some(entry => entry.id === watch.id)) await db.remove(watch.id, current.revision);
    } catch (failure) {
      rollbackError = failure;
    }
    let stillAdded = true;
    try {
      const after = db.load();
      stillAdded = Boolean(after.error) || after.watches.some(entry => entry.id === watch.id);
    } catch (failure) {
      rollbackError ??= failure;
    }
    if (rollbackError || stillAdded) {
      const message = 'This watch was added to your Collection, but it could not be removed from your Wishlist, ' +
        'and the Collection copy could not be rolled back. The watch is now in both places. ' +
        'Open your Collection and remove the extra copy, or remove it from your Wishlist.';
      const failure = Error(message);
      failure.rollbackFailed = true;
      failure.addedWatch = watch;
      failure.addedId = watch.id;
      failure.wishlistError = error?.message ?? String(error);
      failure.rollbackError = rollbackError ? (rollbackError.message ?? String(rollbackError)) : 'The added watch is still in the collection after rollback.';
      throw failure;
    }
    throw Error('This watch could not be moved because the Wishlist could not be updated. Nothing was changed. ' + (error?.message ?? ''));
  }
  return { cancelled: false, watch, state: db.load() };
}

const sum = list => list.reduce((total, value) => total + BigInt(value), 0n);

// Separate financial categories. Each one counts only the watches that have that figure.
export function valueCategories(watches, prices) {
  const list = Array.isArray(watches) ? watches : [];
  const paid = list.filter(watch => watch.purchase != null).map(watch => watch.purchase);
  const estimates = list.filter(watch => watch.estimate != null).map(watch => watch.estimate);
  const retail = [];
  for (const watch of list) {
    const tracked = prices?.forWatch?.(watch)?.value;
    if (tracked && tracked.cents != null) retail.push(tracked.cents);
  }
  const service = [];
  for (const watch of list) {
    for (const record of Array.isArray(watch.vault?.services) ? watch.vault.services : []) {
      if (Number.isSafeInteger(record?.cost) && record.cost >= 0) service.push(record.cost);
    }
  }
  let gain = 0n, gainCount = 0;
  for (const watch of list) {
    if (watch.purchase == null) continue;
    const current = watch.estimate ?? prices?.forWatch?.(watch)?.value?.cents ?? null;
    if (current == null) continue;
    gain += BigInt(current) - BigInt(watch.purchase);
    gainCount++;
  }
  return {
    purchase: { cents: paid.length ? sum(paid) : null, count: paid.length },
    estimate: { cents: estimates.length ? sum(estimates) : null, count: estimates.length },
    retail: { cents: retail.length ? sum(retail) : null, count: retail.length },
    service: { cents: service.length ? sum(service) : null, count: service.length },
    gain: { cents: gainCount ? gain : null, count: gainCount },
    total: list.length
  };
}

export function backupStatusText(backedUpOn, watchCount) {
  if (backedUpOn) return 'Last complete Vault backup: ' + backedUpOn + '.';
  return watchCount ? 'No complete backup recorded yet. Export an encrypted Full Vault backup from More.' : 'No watches saved yet.';
}

export function storageText(estimate) {
  if (!estimate || !Number.isFinite(estimate.usage)) return 'Storage used by this browser: not available.';
  const mb = estimate.usage / (1024 * 1024);
  const used = mb < 0.1 ? 'less than 0.1 MB' : mb.toFixed(1) + ' MB';
  if (Number.isFinite(estimate.quota) && estimate.quota > 0) {
    return 'Storage used by this browser: ' + used + ' of about ' + Math.round(estimate.quota / (1024 * 1024)) + ' MB available.';
  }
  return 'Storage used by this browser: ' + used + '.';
}

export function validatePassphraseChange({ current, next, confirm }) {
  if (!current) return 'Enter your current passphrase. Nothing was changed.';
  if (typeof next !== 'string' || next.length < 8) return 'Use a new passphrase of at least 8 characters. Nothing was changed.';
  if (next !== confirm) return 'The new passphrases did not match. Nothing was changed.';
  if (next === current) return 'Choose a new passphrase that is different from your current one. Nothing was changed.';
  return '';
}
