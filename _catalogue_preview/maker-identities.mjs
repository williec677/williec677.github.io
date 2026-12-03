const key = value => value.trim().normalize('NFC').toLowerCase();
const code = value => key(value).replace(/[^\p{L}\p{N}]/gu, '');

// Keep the case and dial portions of a modern reference intact. Older compact
// references do not establish a strap family.
const wardBandCode = /^(C\d{1,3}-\d{2}[A-Z0-9]{4,}(?:-[A-Z0-9]{4,})?)-(?:B\dR?|BG|[HMNRVW][A-Z0-9]{1,3})$/i;

function wardFamilies(items) {
  const grouped = new Map();
  const buckets = [];
  for (const item of items) {
    const [, name, reference] = item.row;
    const family = wardBandCode.exec(reference)?.[1];
    if (!family) { buckets.push([item]); continue; }
    const groupKey = key(family) + ':' + key(name);
    if (!grouped.has(groupKey)) {
      const group = [];
      grouped.set(groupKey, group);
      buckets.push(group);
    }
    grouped.get(groupKey).push(item);
  }
  return buckets.map(group => {
    const first = group[0];
    if (group.length === 1) return first;
    const [family, name, reference, aliases] = first.row;
    const seen = new Set([code(reference)]);
    const variants = [];
    for (const variant of [
      ...aliases, ...group.slice(1).flatMap(item => [item.row[2], ...item.row[3]]),
      wardBandCode.exec(reference)[1]
    ]) {
      if (typeof variant !== 'string' || seen.has(code(variant))) continue;
      seen.add(code(variant));
      variants.push(variant);
    }
    return { ...first, row: [family, name, reference, variants] };
  });
}

export function identityDirectory(openDatabase, makerDatabase, seed) {
  const brands = new Map();
  const reserved = new Map();
  const makerCodes = new Map();
  for (const entry of seed.entries) {
    const maker = key(entry.maker.value);
    const taken = reserved.get(maker) ?? new Set();
    for (const record of [entry, ...entry.configurations]) {
      for (const name of ['reference_number', 'maker_product_code']) {
        if (record[name]?.value) taken.add(key(record[name].value));
      }
    }
    reserved.set(maker, taken);
  }
  // Use the established dropdown spelling and keep seed entries authoritative.
  for (const name of Object.keys(openDatabase.brands)) brands.set(key(name), { name, rows: new Map() });
  for (const entry of seed.entries) {
    const name = entry.maker.value;
    brands.set(key(name), { name, rows: new Map() });
  }
  for (const dataset of [makerDatabase, openDatabase]) {
    for (const [name, rows] of Object.entries(dataset.brands)) {
      const maker = key(name);
      if (!brands.has(maker)) brands.set(maker, { name, rows: new Map() });
      const target = brands.get(maker).rows;
      if (!makerCodes.has(maker)) makerCodes.set(maker, new Set());
      const claimed = makerCodes.get(maker);
      for (const row of rows) {
        const reference = key(row[2]);
        const taken = reserved.get(maker);
        if (taken?.has(reference) ||
            (maker === 'rolex' && taken?.has(reference.replace(/^m?(.*)-\d{4}$/, '$1')))) continue;
        const normalized = code(reference);
        if (claimed.has(normalized)) continue;
        if (dataset === makerDatabase) claimed.add(normalized);
        if (!target.has(reference)) target.set(reference, { row, evidence: dataset.evidence });
      }
    }
  }
  return [...brands].sort(([, a], [, b]) => a.name.localeCompare(b.name, 'en')).map(([maker, { name, rows }]) => {
    const items = [...rows.values()];
    return [name, maker === 'christopher ward' ? wardFamilies(items) : items];
  }).filter(([, items]) => items.length);
}
