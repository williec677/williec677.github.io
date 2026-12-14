/* Wrist Check days and optional serial numbers. Saved only in this browser under its own key. */
export const EXTRAS_KEY = 'mrtictoctalk:vault-extras:v1';
export const EXTRAS_FORMAT = 'mrtictoctalk.vault-extras';
export const EXTRAS_VERSION = 1;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const serialPattern = /^[A-Za-z0-9 ./#_-]{1,40}$/;
const maxDays = 20000;
const unsaved = 'Browser storage is unavailable or full. Your Wrist Check was not saved.';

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

// Accepts this format only. Unknown or broken entries are dropped instead of failing the whole Vault page.
export function cleanExtras(value, strict = false) {
  const valid = value && typeof value === 'object' && !Array.isArray(value) &&
    value.format === EXTRAS_FORMAT && value.version === EXTRAS_VERSION;
  if (!valid) {
    if (strict) throw Error('Choose a Wrist Check backup file from the Collector Vault.');
    return emptyExtras();
  }
  const result = emptyExtras();
  const wear = value.wear && typeof value.wear === 'object' && !Array.isArray(value.wear) ? value.wear : {};
  for (const [day, id] of Object.entries(wear).slice(0, maxDays)) {
    if (realDay(day) && typeof id === 'string' && idPattern.test(id)) result.wear[day] = id;
  }
  const serials = value.serials && typeof value.serials === 'object' && !Array.isArray(value.serials) ? value.serials : {};
  for (const [id, serial] of Object.entries(serials).slice(0, 5000)) {
    if (!idPattern.test(id) || typeof serial !== 'string') continue;
    try { const clean = cleanSerial(serial); if (clean) result.serials[id] = clean; } catch { /* Skip it. */ }
  }
  return result;
}

export function parseExtrasBackup(raw) {
  if (typeof raw !== 'string' || raw.length > 2 * 1024 * 1024) throw Error('Choose a Wrist Check backup of 2 MB or less.');
  let data;
  try { data = JSON.parse(raw); } catch { throw Error('Choose a Wrist Check backup file from the Collector Vault.'); }
  return cleanExtras(data, true);
}

export const extrasText = extras => JSON.stringify(cleanExtras(extras), null, 2);

// Merge keeps what is on this phone and adds days and serials from the backup that are missing here.
export function mergeExtras(current, incoming) {
  return cleanExtras({ ...emptyExtras(), wear: { ...incoming.wear, ...current.wear }, serials: { ...incoming.serials, ...current.serials } });
}

export function openExtras(storage = globalThis.localStorage) {
  const read = () => {
    try {
      const raw = storage?.getItem(EXTRAS_KEY);
      return raw ? cleanExtras(JSON.parse(raw)) : emptyExtras();
    } catch { return emptyExtras(); }
  };
  const write = extras => {
    const clean = cleanExtras(extras);
    try { storage.setItem(EXTRAS_KEY, JSON.stringify(clean)); } catch { throw Error(unsaved); }
    return clean;
  };
  return {
    load: read,
    save: write,
    wear(day, id) {
      if (!realDay(day)) throw Error('That day could not be read.');
      const extras = read();
      if (id) extras.wear[day] = id; else delete extras.wear[day];
      return write(extras);
    },
    serial(id, value) {
      const extras = read();
      const serial = cleanSerial(value);
      if (serial) extras.serials[id] = serial; else delete extras.serials[id];
      return write(extras);
    },
    clear() {
      try { storage.removeItem(EXTRAS_KEY); } catch { throw Error(unsaved); }
      return emptyExtras();
    }
  };
}

const nameOf = watch => [watch.brand, watch.model].filter(Boolean).join(' ') || 'Unnamed watch';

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
    const id = extras.wear[day];
    if (!ids.has(id)) continue;
    total.set(id, total.get(id) + 1);
    lastWorn.set(id, day);
    if (day >= since) recent.set(id, recent.get(id) + 1);
  }
  const ranked = watches.map(watch => ({ watch, name: nameOf(watch), count: recent.get(watch.id), total: total.get(watch.id) }))
    .sort((a, b) => b.count - a.count || b.total - a.total || a.name.localeCompare(b.name));
  const most = ranked[0]?.count ? ranked[0] : null;
  const least = ranked.length > 1 && days.length ? ranked.at(-1) : null;
  const resting = watches.filter(watch => days.length && (!lastWorn.has(watch.id) || daysBetween(lastWorn.get(watch.id), today) >= 30))
    .map(watch => ({ watch, name: nameOf(watch), last: lastWorn.get(watch.id) ?? null }));
  const todayId = ids.has(extras.wear[today]) ? extras.wear[today] : null;
  return { today: todayId, streak, longest, daysLogged: days.length, last30: ranked, most, least, resting };
}
