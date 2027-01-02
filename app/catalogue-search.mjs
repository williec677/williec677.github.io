// vault-app-file-version:56
// Collector's Vault full compact catalogue search loader.
// Shared lookup and cold split-search engine live in ./split-search.mjs so cold first-visit search
// downloads only the split path.
import {
  SEARCH_INDEX, SEARCH_INDEX_FORMAT, FIELDS, shardName, isValidId, slugifyRef,
  prepareColumn, readCol, createFastLookup, fetchJson, dataUrl, yieldToBrowser
} from './split-search.mjs';
export { SEARCH_INDEX, SEARCH_INDEX_FORMAT, createFastLookup };

function indexFromSearchPayload(data) {
  if (!data || typeof data !== 'object' || data.format !== SEARCH_INDEX_FORMAT || data.version !== 1 ||
      !Number.isSafeInteger(data.count) || data.count < 1 || !Array.isArray(data.brands) || !Array.isArray(data.shards)) {
    return null;
  }
  const bySlug = new Map();
  for (const file of data.shards) {
    if (typeof file !== 'string') return null;
    const match = shardName.exec(file);
    if (!match) return null;
    const slug = match[1];
    let list = bySlug.get(slug);
    if (!list) bySlug.set(slug, list = []);
    list.push(file);
  }
  const brands = [];
  for (const brand of data.brands) {
    if (!brand || typeof brand.name !== 'string' || typeof brand.slug !== 'string') return null;
    const files = bySlug.get(brand.slug);
    if (!files?.length) return null;
    brands.push({ name: brand.name, files });
  }
  return { count: data.count, brands };
}

// Accepts the compact columnar format (PR 2) and a plain array-of-objects format.
// Returns { records, shardOf } where shardOf maps a record id to its brand shard file.
export function decodeSearchIndex(data, index) {
  const shardBrand = new Map();
  const brandByName = new Map();
  for (const brand of index.brands) {
    brandByName.set(brand.name, brand);
    for (const file of brand.files) shardBrand.set(file, brand.name);
  }

  // Fast single-pass columnar decoder (avoids 17,564 intermediate row objects and 158k Object.entries allocations).
  if (data && typeof data === 'object' && !Array.isArray(data) && !Array.isArray(data.records)) {
    if (data.format !== SEARCH_INDEX_FORMAT || data.version !== 1 || !Number.isSafeInteger(data.count) || data.count < 1 ||
        !Array.isArray(data.brands) || !data.columns || typeof data.columns !== 'object') throw Error('Invalid search index');
    const count = data.count;
    if (count !== index.count) throw Error('Search index count does not match the catalogue index');
    const cols = data.columns;
    const bCol = prepareColumn(cols.b, count, 'b');
    const fCol = prepareColumn(cols.f, count, 'f');
    const idCol = prepareColumn(cols.id, count, 'id');
    const refCol = prepareColumn(cols.reference, count, 'reference');
    if (!idCol || !refCol) throw Error('Invalid search index');
    const modelCol = prepareColumn(cols.model, count, 'model');
    const collCol = prepareColumn(cols.collection, count, 'collection');
    const dialCol = prepareColumn(cols.dial, count, 'dial');
    const bezelCol = prepareColumn(cols.bezel, count, 'bezel');
    const metalCol = prepareColumn(cols.metal, count, 'metal');
    const braceCol = prepareColumn(cols.bracelet, count, 'bracelet');
    const sizeCol = prepareColumn(cols.case_size_mm, count, 'case_size_mm');
    const pcCol = prepareColumn(cols.product_code, count, 'product_code');

    // Pre-validate shard dictionary entries once instead of 17,564 times.
    if (fCol?.d) {
      for (let j = 0; j < fCol.d.length; j++) {
        const s = fCol.d[j];
        if (s !== '' && s != null && (!shardName.test(s) || !shardBrand.has(s))) throw Error('Invalid search index shard');
      }
    }
    // Pre-parse case_size_mm dictionary entries once.
    let parsedSizeDict = null;
    if (sizeCol?.d) {
      parsedSizeDict = sizeCol.d.map(raw => {
        if (raw === undefined || raw === null || raw === '') return undefined;
        const str = String(raw);
        const num = Number(raw);
        return Number.isFinite(num) && str.trim() !== '' && !str.includes('x') ? num : str;
      });
    }

    const useIdRule = typeof data.id_rule === 'string';
    const byId = new Map();
    const shardOf = new Map();
    const records = new Array(count);

    for (let i = 0; i < count; i++) {
      const brand = data.brands[readCol(bCol, i)];
      if (!brand || typeof brand.name !== 'string') throw Error('Invalid search index brand');
      const maker = brand.name;
      const rawRef = readCol(refCol, i);
      const reference = rawRef == null ? '' : String(rawRef);
      const rawId = readCol(idCol, i);
      let id;
      if (useIdRule) {
        const slug = typeof brand.slug === 'string' ? brand.slug : '';
        const suffix = rawId === 0 || rawId === '0' || rawId === undefined || rawId === '' || rawId === null
          ? slugifyRef(reference)
          : String(rawId);
        id = slug + '-' + suffix;
      } else {
        id = rawId;
      }
      if (!isValidId(id) || byId.has(id)) throw Error('Invalid search index id');

      let shard = fCol ? readCol(fCol, i) : undefined;
      if (shard === '' || shard === null) shard = undefined;
      if (shard !== undefined) {
        if (!fCol.d && (!shardName.test(shard) || !shardBrand.has(shard))) throw Error('Invalid search index shard');
        if (shardBrand.get(shard) !== maker) throw Error('Search index shard does not match its brand');
      } else {
        const entry = brandByName.get(maker);
        if (!entry) throw Error('Invalid search index maker');
        shard = entry.files.length === 1 ? entry.files[0] : null;
      }
      shardOf.set(id, shard);

      const record = { id, maker, reference, compact: true };
      const model = readCol(modelCol, i);
      if (typeof model === 'string' && model !== '') record.model = model;
      const coll = readCol(collCol, i);
      if (typeof coll === 'string' && coll !== '') record.collection = coll;
      else record.collection = record.model ?? '';
      const dial = readCol(dialCol, i);
      if (typeof dial === 'string' && dial !== '') record.dial = dial;
      const bezel = readCol(bezelCol, i);
      if (typeof bezel === 'string' && bezel !== '') record.bezel = bezel;
      const metal = readCol(metalCol, i);
      if (typeof metal === 'string' && metal !== '') record.metal = metal;
      const bracelet = readCol(braceCol, i);
      if (typeof bracelet === 'string' && bracelet !== '') record.bracelet = bracelet;
      if (parsedSizeDict) {
        const code = sizeCol.i[i];
        if (typeof code !== 'number' || code < 0 || code >= parsedSizeDict.length || (code | 0) !== code) {
          throw Error('Invalid search index column case_size_mm');
        }
        const sz = parsedSizeDict[code];
        if (sz !== undefined) record.case_size_mm = sz;
      } else if (sizeCol) {
        const rawSz = sizeCol.arr[i];
        if (rawSz !== undefined && rawSz !== null && rawSz !== '') {
          const str = String(rawSz);
          const num = Number(rawSz);
          record.case_size_mm = Number.isFinite(num) && str.trim() !== '' && !str.includes('x') ? num : str;
        }
      }
      const pc = readCol(pcCol, i);
      if (typeof pc === 'string' && pc) record.product_code = pc;
      byId.set(id, record);
      records[i] = record;
    }
    return { records, shardOf, byId };
  }

  // Fallback for plain array-of-objects or { records: [...] } format.
  if (data && typeof data === 'object' && Array.isArray(data.records)) {
    return decodeSearchIndex(data.records, index);
  }
  if (!Array.isArray(data)) throw Error('Invalid search index');
  const ids = new Set();
  const shardOf = new Map();
  const records = data.map(row => {
    if (!row || typeof row !== 'object') throw Error('Invalid search index row');
    const maker = row.maker ?? row.brand;
    const id = row.id;
    if (!isValidId(id) || ids.has(id)) throw Error('Invalid search index id');
    ids.add(id);
    let shard = row.shard ?? row.file;
    if (shard !== undefined && (!shardName.test(shard) || !shardBrand.has(shard))) throw Error('Invalid search index shard');
    if (shard === undefined) {
      const entry = brandByName.get(maker);
      if (!entry) throw Error('Invalid search index maker');
      shard = entry.files.length === 1 ? entry.files[0] : null;
    }
    if (shard && shardBrand.get(shard) !== maker) throw Error('Search index shard does not match its brand');
    shardOf.set(id, shard);
    const record = { id, maker, reference: String(row.reference ?? ''), compact: true };
    for (const name of ['model', 'collection', 'dial', 'bezel', 'metal', 'bracelet']) {
      if (typeof row[name] === 'string' && row[name] !== '') record[name] = row[name];
    }
    if (row.collection === undefined) record.collection = record.model ?? '';
    if (row.case_size_mm !== undefined && row.case_size_mm !== '') {
      const size = Number(row.case_size_mm);
      record.case_size_mm = Number.isFinite(size) && String(row.case_size_mm).trim() !== '' && !String(row.case_size_mm).includes('x')
        ? size : String(row.case_size_mm);
    }
    if (typeof row.product_code === 'string' && row.product_code) record.product_code = row.product_code;
    return record;
  });
  if (records.length !== index.count) throw Error('Search index count does not match the catalogue index');
  return { records, shardOf };
}

// Lookup with the same query rules as watch-search/lookup.js createLookup, built without MiniSearch.
// Word searches scan one prepared text per watch, built once while the catalogue loads.
export async function loadCompactCatalogue({ base = import.meta.url, fetcher = (...args) => fetch(...args), nicknames, nicknamesPromise, preloaded } = {}) {
  const payloadPromise = (preloaded?.searchIndex ?? fetchJson(dataUrl(SEARCH_INDEX, base), fetcher)).catch(error => {
    // Network failures and timeouts propagate so the app shows Retry; only unreadable content falls back.
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError' || error instanceof TypeError ||
        /failed/i.test(error?.message ?? '')) throw error;
    return { invalid: true }; // Not JSON (for example a 404 page): treat as not published.
  });
  // nicknames.json is small but can stall on a slow CDN. Never wait for it: use nicknames that are already
  // available synchronously, otherwise start with none and attach them when nicknamesPromise settles.
  const payload = await payloadPromise;
  const resolvedNicknames = Array.isArray(nicknames) ? nicknames : [];
  const lateNicknames = nicknamesPromise && !Array.isArray(nicknames) ? Promise.resolve(nicknamesPromise) : null;
  if (payload.invalid || payload.missing) return null;
  let index = preloaded?.index ? await preloaded.index : indexFromSearchPayload(payload.data);
  if (!index) {
    const { loadIndex } = await import('../watch-search/catalogue.js');
    index = await loadIndex();
  }
  let decoded;
  try { decoded = decodeSearchIndex(payload.data, index); } catch { return null; }
  const { records, shardOf } = decoded;
  // Compact search-index brands only carry a name and slug. Brand progress meters need each brand's count.
  const brandCounts = new Map();
  for (const record of records) brandCounts.set(record.maker, (brandCounts.get(record.maker) || 0) + 1);
  for (const brand of index.brands) brand.count = brandCounts.get(brand.name) || 0;
  const lookup = createFastLookup(records, resolvedNicknames ?? []);
  const byId = decoded.byId ?? new Map(records.map(record => [record.id, record]));
  Object.defineProperty(records, '__byId', { value: byId, configurable: true });
  const shards = new Map();
  const full = new Map();
  let catalogueModPromise;
  const getValidRecord = () => (catalogueModPromise ??= import('../watch-search/catalogue.js')).then(m => m.validRecord);

  function loadShard(file) {
    if (!shards.has(file)) {
      shards.set(file, Promise.all([fetchJson(dataUrl(file, base), fetcher), getValidRecord()]).then(([{ data, missing }, validRecord]) => {
        const brand = index.brands.find(entry => entry.files.includes(file));
        if (missing || !Array.isArray(data) || !brand || !data.every(record => validRecord(record, brand.name))) {
          throw Error('Catalogue details could not be loaded');
        }
        for (const record of data) full.set(record.id, record);
        lookup.addProductCodes(data);
        return data;
      }).catch(error => { shards.delete(file); throw error; }));
    }
    return shards.get(file);
  }

  // Full verified record for a compact search result, from its single brand shard (cached in memory).
  async function hydrate(record) {
    if (!record?.compact) return record;
    if (full.has(record.id)) return full.get(record.id);
    const shard = shardOf.get(record.id);
    const entry = index.brands.find(brand => brand.name === record.maker);
    const files = shard ? [shard] : entry?.files ?? [];
    for (const file of files) {
      await loadShard(file);
      if (full.has(record.id)) return full.get(record.id);
    }
    throw Error('Catalogue details could not be loaded');
  }

  // Replaces compact records in place with full records for the given brands (used for saved collection watches).
  async function hydrateBrands(makers) {
    const wanted = new Set(makers);
    const files = index.brands.filter(brand => wanted.has(brand.name)).flatMap(brand => brand.files);
    const loaded = await Promise.all(files.map(loadShard));
    for (const shard of loaded) applyFull(shard);
    return records;
  }

  function applyFull(shardRecords) {
    if (shardRecords) {
      for (const complete of shardRecords) {
        const record = byId.get(complete.id);
        if (record && record.compact) {
          for (const key of Object.keys(record)) if (!(key in complete)) delete record[key];
          Object.assign(record, complete);
        }
      }
      return;
    }
    for (const [id, complete] of full) {
      const record = byId.get(id);
      if (record && record.compact) {
        for (const key of Object.keys(record)) if (!(key in complete)) delete record[key];
        Object.assign(record, complete);
      }
    }
  }

  // Loads only the shard files that contain the given records (one file per shard, cached in memory).
  async function hydrateRecords(list) {
    const files = new Set();
    for (const record of list) {
      if (!record?.compact || full.has(record.id)) continue;
      const shard = shardOf.get(record.id);
      if (shard) files.add(shard);
      else for (const file of index.brands.find(brand => brand.name === record.maker)?.files ?? []) files.add(file);
    }
    const loaded = await Promise.all([...files].map(loadShard));
    for (const shard of loaded) applyFull(shard);
    if (!loaded.length) {
      for (const item of list) {
        const complete = full.get(item.id);
        const record = byId.get(item.id);
        if (complete && record && record.compact) {
          for (const key of Object.keys(record)) if (!(key in complete)) delete record[key];
          Object.assign(record, complete);
        }
      }
    }
    return records;
  }

  const nicknamesReady = attachLateNicknames(lookup, lateNicknames);
  return { index, records, lookup, compact: true, hydrate, hydrateBrands, hydrateRecords, byId, shardOf, nicknamesReady };
}

// Resolves with the late nickname list once it has been attached to the lookup (or [] when none arrived).
function attachLateNicknames(lookup, lateNicknames) {
  if (!lateNicknames) return Promise.resolve([]);
  return lateNicknames.then(list => {
    if (!Array.isArray(list) || !list.length) return [];
    lookup.setNicknames(list);
    return list;
  }, () => []);
}


// Fallback when search-index.json is not published: the existing full loader (all brand shards), indexed with the
// same fast lookup so the lookup rebuild stall is still avoided. records already carry product_code here.
export async function loadFullCatalogueFast({ fetcher = (...args) => fetch(...args), nicknames = [], fullLoader } = {}) {
  const { loadCatalogue } = await import('../watch-search/catalogue.js');
  const { index, records } = await (fullLoader ?? loadCatalogue)();
  await yieldToBrowser();
  const lookup = createFastLookup(records, nicknames);
  await lookup.buildWordsChunked();
  const hydrate = async record => record;
  const hydrateBrands = async () => records;
  const hydrateRecords = async () => records;
  return { index, records, lookup, compact: false, hydrate, hydrateBrands, hydrateRecords, nicknamesReady: Promise.resolve([]) };
}

// Loads nicknames (small, optional) and then the compact index, falling back to the full catalogue.
export async function loadSearchCatalogue({ base = import.meta.url, fetcher = (...args) => fetch(...args), fullLoader, preloaded } = {}) {
  const nicknamesPromise = preloaded?.nicknames ?? Promise.resolve().then(async () => {
    try {
      const response = await fetcher(new URL('../watch-search/lookup/nicknames.json', base).href, { credentials: 'omit' });
      if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data)) return data;
      }
    } catch { /* Nicknames are optional; search still works without them. */ }
    return [];
  });
  const compact = await loadCompactCatalogue({ base, fetcher, nicknamesPromise, preloaded });
  if (compact) return compact;
  // The full fallback also starts without waiting for nicknames; they attach when they arrive.
  const full = await loadFullCatalogueFast({ fetcher, nicknames: [], fullLoader });
  full.nicknamesReady = attachLateNicknames(full.lookup, nicknamesPromise);
  return full;
}

// Split search index for a fast cold first search on a phone.
export {
  SEARCH_ROUTER, SEARCH_ROUTER_FORMAT, SEARCH_SHARD_FORMAT, SEARCH_SHARD_DIR, SPLIT_MAX_SHARDS,
  createSearchRouter, decodeSearchShard, createSplitSearch
} from './split-search.mjs';
