const catalogue = new Map();
const optionalText = ['model', 'dial', 'bezel', 'bracelet', 'metal'];
const nonblank = value => typeof value === 'string' && value.trim() !== '';
const positiveCount = value => Number.isSafeInteger(value) && value > 0;

export function validIndex(index) {
  if (index?.format !== 'mrtictoctalk.public-catalogue' || index.version !== 1 ||
      !Array.isArray(index.brands) || !index.brands.length) return false;
  const names = new Set();
  const files = new Set();
  let count = 0;
  for (const entry of index.brands) {
    if (!nonblank(entry?.name) || names.has(entry.name) || !positiveCount(entry.count) ||
        !Array.isArray(entry.files) || !entry.files.length) return false;
    names.add(entry.name);
    count += entry.count;
    for (const file of entry.files) {
      if (typeof file !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*-[1-9]\d*\.json$/.test(file) || files.has(file)) return false;
      files.add(file);
    }
  }
  return Number.isSafeInteger(count) && index.count === count;
}

export function validRecord(record, maker) {
  if (record?.maker !== maker || !['id', 'collection', 'reference', 'product_code'].every(key => nonblank(record[key])) ||
      !optionalText.every(key => record[key] === undefined || typeof record[key] === 'string')) return false;
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(record.id)) return false;
  const size = record.case_size_mm;
  if (size !== undefined) {
    const dimensions = typeof size === 'string' && /^\d+(?:\.\d+)? x \d+(?:\.\d+)?$/.test(size)
      ? size.split(' x ').map(Number) : [size];
    if (!dimensions.every(value => Number.isFinite(value) && value > 10 && value < 70)) return false;
  }
  const checked = Date.parse(record.checked_on);
  if (typeof record.checked_on !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(record.checked_on) ||
      !Number.isFinite(checked) || new Date(checked).toISOString().slice(0, 10) !== record.checked_on) return false;
  if (!nonblank(record.source_url)) return false;
  let source;
  try { source = new URL(record.source_url); } catch { return false; }
  return source.protocol === 'https:' && !source.username && !source.password;
}

async function json(file, validate) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(new URL('./data/' + file, import.meta.url), { credentials: 'omit', cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw new Error('Catalogue request failed');
    const data = await response.json();
    if (!validate(data)) throw new Error('Invalid catalogue data');
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function load(file, validate) {
  // Share in-flight requests and keep validated responses for later searches.
  if (!catalogue.has(file)) {
    catalogue.set(file, json(file, validate).catch(error => {
      catalogue.delete(file);
      throw error;
    }));
  }
  return catalogue.get(file);
}

export const loadIndex = () => load('index.json', validIndex);

export async function recordsFor(entry) {
  const indexRequest = catalogue.get('index.json');
  const requests = entry.files.map(file => load(file, records => Array.isArray(records) && records.length > 0 &&
    records.every(record => validRecord(record, entry.name)) && new Set(records.map(record => record.id)).size === records.length));
  const records = (await Promise.all(requests)).flat();
  if (records.length !== entry.count || new Set(records.map(record => record.id)).size !== records.length) {
    // The index has no per-file counts, so any file in this group could be stale.
    entry.files.forEach((file, i) => {
      if (catalogue.get(file) === requests[i]) catalogue.delete(file);
    });
    if (catalogue.get('index.json') === indexRequest) catalogue.delete('index.json');
    throw new Error('Incomplete catalogue');
  }
  return records;
}

export async function loadCatalogue() {
  const index = await loadIndex();
  const records = (await Promise.all(index.brands.map(recordsFor))).flat();
  if (new Set(records.map(record => record.id)).size !== records.length) throw new Error('Duplicate catalogue identifier');
  return { index, records };
}
