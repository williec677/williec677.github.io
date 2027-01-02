// vault-app-file-version:55
/* Wrist Check days and optional serial numbers. Saved only in this browser under their own key,
   and carried inside the main Vault JSON backup as "vault_extras". */
export const EXTRAS_KEY = 'mrtictoctalk:vault-extras:v1';
export const EXTRAS_FORMAT = 'mrtictoctalk.vault-extras';
export const EXTRAS_VERSION = 1;
export const BACKUP_FIELD = 'vault_extras';
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const serialPattern = /^[A-Za-z0-9 ./#_-]{1,40}$/;
const maxDays = 20000;
const maxPerDay = 50;
const unsaved = 'Browser storage is unavailable or full. Your Wrist Check was not saved.';
const unreadable = 'This backup has Wrist Check data that could not be read, so nothing was imported.';

export const emptyExtras = () => ({ format: EXTRAS_FORMAT, version: EXTRAS_VERSION, wear: {}, serials: {} });

export function realDay(value) {
  if (typeof value !== 'string' || !dayPattern.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

export const localDay = (now = new Date()) => [now.getFullYear(), now.getMonth() + 1, now.getDate()]
  .map((part, index) => String(part).padStart(index ? 2 : 4, '0')).join('-');

export function addDays(day, count) {
  const parsed = new Date(day + 'T00:00:00Z');
  parsed.setUTCDate(parsed.getUTCDate() + count);
  return parsed.toISOString().slice(0, 10);
}

export const daysBetween = (from, to) => Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000);

export function cleanSerial(value) {
  const serial = String(value ?? '').trim().replace(/\s+/g, ' ');
  if (!serial) return '';
  if (!serialPattern.test(serial)) throw Error('Use letters, numbers and spaces for the serial number (40 characters or fewer).');
  return serial;
}

// Shows the last 4 characters and hides the rest. Short serials are hidden completely.
export function maskSerial(serial) {
  const text = String(serial ?? '');
  if (!text) return '';
  if (text.length <= 4) return '\u2022'.repeat(text.length);
  return '\u2022'.repeat(Math.min(text.length - 4, 8)) + text.slice(-4);
}

// A day holds a list of watch ids with no repeats. Earlier saves held one id as text, which still loads.
function cleanDay(value) {
  const list = Array.isArray(value) ? value : [value];
  return [...new Set(list.filter(id => typeof id === 'string' && idPattern.test(id)))].slice(0, maxPerDay);
}

// Unknown or broken entries are dropped instead of failing the whole Vault page.
export function cleanExtras(value) {
  const valid = value && typeof value === 'object' && !Array.isArray(value) && value.version === EXTRAS_VERSION;
  if (!valid) return emptyExtras();
  const result = emptyExtras();
  const wear = value.wear && typeof value.wear === 'object' && !Array.isArray(value.wear) ? value.wear : {};
  for (const [day, entry] of Object.entries(wear).slice(0, maxDays)) {
    if (!realDay(day)) continue;
    const ids = cleanDay(entry);
    if (ids.length) result.wear[day] = ids;
  }
  const serials = value.serials && typeof value.serials === 'object' && !Array.isArray(value.serials) ? value.serials : {};
  for (const [id, serial] of Object.entries(serials).slice(0, 5000)) {
    if (!idPattern.test(id) || typeof serial !== 'string') continue;
    try { const clean = cleanSerial(serial); if (clean) result.serials[id] = clean; } catch { /* Skip it. */ }
  }
  return result;
}

export const isEmptyExtras = extras => !Object.keys(extras.wear).length && !Object.keys(extras.serials).length;

// Merge keeps this phone's entries and adds the backup's missing watches per day and missing serials.
export function mergeExtras(current, incoming) {
  const wear = {};
  for (const day of new Set([...Object.keys(current.wear), ...Object.keys(incoming.wear)])) {
    wear[day] = [...new Set([...(current.wear[day] ?? []), ...(incoming.wear[day] ?? [])])];
  }
  return cleanExtras({ ...emptyExtras(), wear, serials: { ...incoming.serials, ...current.serials } });
}

// Adds the Wrist Check data to the main Vault backup text. Backups with no Wrist Check data stay exactly as before.
export function withExtras(backupJson, extras) {
  const clean = cleanExtras(extras);
  if (isEmptyExtras(clean)) return backupJson;
  const data = JSON.parse(backupJson);
  data[BACKUP_FIELD] = { version: EXTRAS_VERSION, wear: clean.wear, serials: clean.serials };
  return JSON.stringify(data, null, 2) + '\n';
}

// Separate optional app and Wrist Check data before the shared records parser runs.
export function splitBackup(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { return { main: raw, extras: null }; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { main: raw, extras: null };
  let portfolio;
  if (data.format === 'mrtictoctalk.collection' && ('binders' in data || 'value_history' in data)) {
    const { binders, value_history, ...records } = data;
    portfolio = { binders, value_history };
    data = records;
  }
  if (!(BACKUP_FIELD in data)) {
    return portfolio ? { main: JSON.stringify(data), extras: null, portfolio } : { main: raw, extras: null };
  }
  const { [BACKUP_FIELD]: part, ...rest } = data;
  if (!part || typeof part !== 'object' || Array.isArray(part) || part.version !== EXTRAS_VERSION) throw Error(unreadable);
  return { main: JSON.stringify(rest), extras: cleanExtras(part), ...(portfolio && { portfolio }) };
}

export function openExtras(storage) {
  const read = () => {
    try {
      const raw = (storage ?? globalThis.localStorage).getItem(EXTRAS_KEY);
      return raw ? cleanExtras(JSON.parse(raw)) : emptyExtras();
    } catch { return emptyExtras(); }
  };
  const write = extras => {
    const clean = cleanExtras(extras);
    try { (storage ?? globalThis.localStorage).setItem(EXTRAS_KEY, JSON.stringify(clean)); } catch { throw Error(unsaved); }
    return clean;
  };
  return {
    load: read,
    save: write,
    // One tap per watch. Returns whether the watch is now logged for the day.
    toggle(day, id) {
      if (!realDay(day)) throw Error('That day could not be read.');
      if (typeof id !== 'string' || !idPattern.test(id)) throw Error('That watch could not be read.');
      const extras = read();
      const list = extras.wear[day] ?? [];
      const on = !list.includes(id);
      const next = on ? [...list, id] : list.filter(item => item !== id);
      if (next.length) extras.wear[day] = next; else delete extras.wear[day];
      write(extras);
      return on;
    },
    serial(id, value) {
      const extras = read();
      const serial = cleanSerial(value);
      if (serial) extras.serials[id] = serial; else delete extras.serials[id];
      return write(extras);
    },
    clear() {
      try { (storage ?? globalThis.localStorage).removeItem(EXTRAS_KEY); } catch { throw Error(unsaved); }
      return emptyExtras();
    }
  };
}

const nameOf = watch => [watch.brand, watch.model].filter(Boolean).join(' ') || 'Unnamed watch';

// The streak counts consecutive days with at least one watch logged. It stays alive until the end of today when yesterday was logged.
export function wearStats(extras, watches, today = localDay()) {
  const ids = new Set(watches.map(watch => watch.id));
  const days = Object.keys(extras.wear).filter(day => day <= today).sort();
  const logged = new Set(days);
  let streak = 0;
  let cursor = logged.has(today) ? today : addDays(today, -1);
  while (logged.has(cursor)) { streak += 1; cursor = addDays(cursor, -1); }
  let longest = 0, run = 0, previous = null;
  for (const day of days) {
    run = previous && daysBetween(previous, day) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  const since = addDays(today, -29);
  const recent = new Map(watches.map(watch => [watch.id, 0]));
  const total = new Map(watches.map(watch => [watch.id, 0]));
  const lastWorn = new Map();
  for (const day of days) {
    for (const id of extras.wear[day]) {
      if (!ids.has(id)) continue;
      total.set(id, total.get(id) + 1);
      lastWorn.set(id, day);
      if (day >= since) recent.set(id, recent.get(id) + 1);
    }
  }
  const ranked = watches.map(watch => ({ watch, name: nameOf(watch), count: recent.get(watch.id), total: total.get(watch.id) }))
    .sort((a, b) => b.count - a.count || b.total - a.total || a.name.localeCompare(b.name));
  const most = ranked[0]?.count ? ranked[0] : null;
  const least = ranked.length > 1 && days.length ? ranked.at(-1) : null;
  const resting = watches.filter(watch => days.length && (!lastWorn.has(watch.id) || daysBetween(lastWorn.get(watch.id), today) >= 30))
    .map(watch => ({ watch, name: nameOf(watch), last: lastWorn.get(watch.id) ?? null }));
  const todayIds = (extras.wear[today] ?? []).filter(id => ids.has(id));
  return { today: todayIds, streak, longest, daysLogged: days.length, last30: ranked, most, least, resting };
}
