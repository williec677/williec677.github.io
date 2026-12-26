// Verified catalogue records: the only records that may ever be published.
// A record is verified when one person or pass compared every field with the maker's own page and found a match.
export const FORMAT = 'mrtictoctalk.verified-catalogue';
export const VERSION = 1;
export const PUBLIC_FIELDS = ['id', 'maker', 'collection', 'model', 'reference', 'product_code', 'dial', 'bezel', 'bracelet',
  'case_size_mm', 'metal', 'source_url', 'checked_on', 'production_status'];
const SOURCE_FIELDS = [...PUBLIC_FIELDS.filter(field => !['source_url', 'checked_on'].includes(field)), 'strap_text', 'verification', 'human_review'];
const VERIFICATION_FIELDS = ['status', 'source_url', 'extracted_on', 'checked_on', 'checker'];
// A documented human review: who-readable file name and calendar date of the page-by-page read. PASS, or UNSURE only for the
// accepted blank-model case where the maker page prints just the collection name.
const REVIEW_FIELDS = ['status', 'verdict', 'source_file', 'reviewed_on'];
export const REVIEW_VERDICTS = ['PASS'];
// Any key that looks like money is refused everywhere in public data.
export const PRICE_KEY = /price|msrp|retail|cost|valuation|amount|currency|usd|eur|chf|gbp|estimate|purchase/i;
// Catches amounts written in words, with no currency symbol: "9,000 dollars", "retail price 9,000 USD", "priced at 9000".
const MONEY = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?`;
const CURRENCY = String.raw`(?:usd|eur|chf|gbp|dollars?|euros?|francs?)`;
const LABEL = String.raw`(?:prices?|priced|retail|msrp|list)`;
export const PRICE_TEXT = new RegExp(
  String.raw`(?:(?:^|[^A-Za-z])${CURRENCY}\s*(?:of\s+)?${MONEY}\b|\b${MONEY}\s*${CURRENCY}\b|\b${LABEL}\b(?:[^\dA-Za-z]+(?:at|of|is|was|from|to|in))?,?[^\dA-Za-z]*${MONEY})`,
  'i');
export const hasPriceText = value => typeof value === 'string' && PRICE_TEXT.test(value);
export const MAKER_HOSTS = { Omega: ['www.omegawatches.com'], Rolex: ['www.rolex.com'], 'Audemars Piguet': ['www.audemarspiguet.com'],
  'Patek Philippe': ['www.patek.com'], 'Grand Seiko': ['www.grand-seiko.com'], Seiko: ['www.seikowatches.com'], Breitling: ['www.breitling.com'],
  Hamilton: ['www.hamiltonwatch.com'], Longines: ['www.longines.com'], Tissot: ['www.tissotwatches.com'], Mido: ['www.midowatches.com'],
  Rado: ['www.rado.com'], Breguet: ['www.breguet.com'], 'Glashütte Original': ['www.glashuette-original.com'], 'Ulysse Nardin': ['www.ulysse-nardin.com'],
  Oris: ['www.oris.ch'], Cartier: ['www.cartier.com'], 'Frederique Constant': ['frederiqueconstant.com'], 'Raymond Weil': ['www.raymond-weil.com'],
  Bremont: ['www.bremont.com'], 'NOMOS Glashütte': ['nomos-glashuette.com'], Chopard: ['www.chopard.com'], Timex: ['timex.com'], Orient: ['www.orientwatchusa.com'], Piaget: ['www.piaget.com'], Swatch: ['www.swatch.com'], Alpina: ['alpinawatches.com'], 'Bell & Ross': ['bellross.com'], Yema: ['yema.com'], Luminox: ['luminox.com'], Mondaine: ['mondaine.com'], Marathon: ['www.marathonwatch.com'], Laco: ['www.laco-watches.com'], 'Mühle-Glashütte': ['www.muehle-glashuette.de'], Shinola: ['www.shinola.com'], 'H. Moser & Cie.': ['h-moser.com'], Squale: ['www.squale.ch'], Formex: ['formexwatch.com'], 'Maurice Lacroix': ['www.mauricelacroix.com'], 'Girard-Perregaux': ['www.girard-perregaux.com'], 'Christopher Ward': ['www.christopherward.com'], Bulova: ['www.bulova.com'], Doxa: ['doxawatches.com'], Citizen: ['www.citizenwatch.com'], Junghans: ['junghans.de'], Glycine: ['www.glycinewatches.com'], Herbelin: ['herbelin.com'], Venezianico: ['www.venezianico.com'], Sternglas: ['www.sternglas.de'], Tutima: ['tutima.com'], Davosa: ['www.davosa.com'], Epos: ['epos.ch'], Hanhart: ['www.hanhart.com'], Fortis: ['www.fortis-swiss.com'], MeisterSinger: ['meistersinger.com'], 'Favre Leuba': ['www.favreleuba.com'], Archimede: ['www.archimede-watches.com'], Junkers: ['www.junkers.de'], Steinhart: ['www.steinhartwatches.de'], Circula: ['circulawatches.com'], Lorier: ['www.lorierwatches.com'], Serica: ['serica-watches.com'], Certina: ['www.certina.com'], Movado: ['www.movado.com'], Tudor: ['www.tudorwatch.com'] };

const fail = (id, field, reason) => { throw new Error(id + ' · ' + field + ' · ' + reason); };
const calendar = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && (() => {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
})();
const text = (value, max = 200) => typeof value === 'string' && value.trim() === value && value.length <= max && !/[\u0000-\u001F<>]/.test(value);

export function assertNoPrice(value, where = 'value') {
  if (Array.isArray(value)) value.forEach((item, i) => assertNoPrice(item, where + '[' + i + ']'));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (PRICE_KEY.test(key)) fail(where, key, 'Price fields are never public');
      assertNoPrice(item, where + '.' + key);
    }
  } else if (typeof value === 'string' && (/[$€£¥]\s?\d/.test(value) || hasPriceText(value))) fail(where, 'text', 'Price text is never public');
}

// Official Rolex Certified Pre-Owned listings on Watches of Switzerland UK, approved only for discontinued Rolex references.
// The retailer host is never a maker host: only a listing whose path names Rolex Certified Pre-Owned qualifies, and only on a
// Rolex record marked discontinued. Listing paths look like /Rolex-Certified-Pre+Owned-Submariner-14060/p/406106051490,
// sometimes with an extra /0/ segment before /p/.
export const ROLEX_CPO_HOST = 'www.watches-of-switzerland.co.uk';
const ROLEX_CPO_PATH = /^\/Rolex-Certified-Pre\+Owned-[A-Za-z0-9+-]+(?:\/0)?\/p\/\d+$/;
export function rolexCpoListing(maker, productionStatus, address) {
  return maker === 'Rolex' && productionStatus === 'discontinued' && address.hostname === ROLEX_CPO_HOST &&
    ROLEX_CPO_PATH.test(address.pathname);
}

export function makerAddress(id, maker, url, allowFixture = false, productionStatus) {
  let address;
  try { address = new URL(url); } catch { fail(id, 'source_url', 'Expected an HTTPS maker address'); }
  if (address.protocol !== 'https:' || address.username || address.password || address.port || address.search || address.hash ||
      !((MAKER_HOSTS[maker] ?? []).includes(address.hostname) || rolexCpoListing(maker, productionStatus, address))) {
    fail(id, 'source_url', 'Address is not an official maker page');
  }
  if (!allowFixture && /fixture/i.test(address.pathname)) fail(id, 'source_url', 'Fixture data is never public');
  return address;
}

// Checks one verified source record. Anything that is not explicitly verified is refused, never skipped.
// Official case size: a single millimetre number between 10 and 70, or the maker's printed two-dimension size (for example "55 x 45") without the unit.
export function officialCaseSize(value) {
  if (Number.isFinite(value) && value > 10 && value < 70) return true;
  if (typeof value === 'string' && /^\d+(?:\.\d+)? x \d+(?:\.\d+)?$/.test(value)) {
    const [a, b] = value.split(' x ').map(Number);
    return a > 10 && a < 70 && b > 10 && b < 70;
  }
  return false;
}

// Production status, only when documented. Records read from the maker's current product pages carry none and are shown as current.
export const PRODUCTION_STATUSES = ['current', 'discontinued', 'vintage', 'limited'];

export function assertVerified(record, { allowFixture = false } = {}) {
  const id = typeof record?.id === 'string' ? record.id : 'Missing ID';
  if (!record || typeof record !== 'object' || Array.isArray(record)) fail(id, 'record', 'Expected an object');
  const extra = Object.keys(record).find(key => !SOURCE_FIELDS.includes(key));
  if (extra) fail(id, extra, 'Field is not allowed in a verified record');
  assertNoPrice(record, id);
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(id)) fail(id, 'id', 'Expected a stable lowercase ID');
  if (!allowFixture && /fixture/i.test(JSON.stringify(record))) fail(id, 'record', 'Fixture data is never public');
  const v = record.verification;
  if (!v || typeof v !== 'object' || v.status !== 'verified') fail(id, 'verification.status', 'Only verified records may be published');
  const vExtra = Object.keys(v).find(key => !VERIFICATION_FIELDS.includes(key));
  if (vExtra) fail(id, 'verification.' + vExtra, 'Field is not allowed');
  if (record.human_review !== undefined) {
    const r = record.human_review;
    if (!r || typeof r !== 'object' || Array.isArray(r)) fail(id, 'human_review', 'Expected an object');
    const rExtra = Object.keys(r).find(key => !REVIEW_FIELDS.includes(key));
    if (rExtra) fail(id, 'human_review.' + rExtra, 'Field is not allowed');
    if (r.status !== 'reviewed') fail(id, 'human_review.status', 'Only a reviewed record counts as human reviewed');
    if (!REVIEW_VERDICTS.includes(r.verdict)) fail(id, 'human_review.verdict', 'Only an explicit PASS verdict qualifies');
    if (!text(r.source_file, 120) || !r.source_file) fail(id, 'human_review.source_file', 'Expected the review file name');
    if (!calendar(r.reviewed_on)) fail(id, 'human_review.reviewed_on', 'Expected a calendar date');
  }
  makerAddress(id, record.maker, v.source_url, allowFixture, record.production_status);
  for (const field of ['extracted_on', 'checked_on']) if (!calendar(v[field])) fail(id, 'verification.' + field, 'Expected a calendar date');
  if (v.checked_on < v.extracted_on) fail(id, 'verification.checked_on', 'Checked before it was read');
  if (!text(v.checker) || !v.checker) fail(id, 'verification.checker', 'Expected who checked it');
  for (const field of ['maker', 'collection', 'reference', 'product_code']) if (!text(record[field]) || !record[field]) fail(id, field, 'Required');
  for (const field of ['model', 'dial', 'bezel', 'bracelet', 'metal', 'strap_text']) if (record[field] !== undefined && !text(record[field], 300)) fail(id, field, 'Expected plain text');
  if (record.case_size_mm !== undefined && !officialCaseSize(record.case_size_mm)) fail(id, 'case_size_mm', 'Expected a size in millimetres');
  if (record.production_status !== undefined && !PRODUCTION_STATUSES.includes(record.production_status)) {
    fail(id, 'production_status', 'Expected current, discontinued, vintage or limited');
  }
  return record;
}

// Official strap wording is shown after the bracelet name, with the first letter lowered so it reads as one phrase.
export function publicBracelet(record) {
  const base = record.bracelet ?? '';
  const detail = record.strap_text;
  if (!detail) return base;
  const tail = detail.charAt(0).toLocaleLowerCase('en-US') + detail.slice(1);
  if (!base) return tail;
  return base.endsWith(tail) || base.endsWith(detail) ? base : base + ', ' + tail;
}

// The public shape: verified identity facts, the maker page and the check date. Nothing internal.
export function publicRecord(record) {
  assertVerified(record);
  const out = {};
  for (const field of PUBLIC_FIELDS) {
    const value = field === 'bracelet' ? publicBracelet(record)
      : field === 'source_url' || field === 'checked_on' ? record.verification[field] : record[field];
    if (value !== undefined && value !== '') out[field] = value;
  }
  return out;
}

export function readVerifiedFile(data, name = 'verified file') {
  if (!data || data.format !== FORMAT || data.version !== VERSION || typeof data.maker !== 'string' || !Array.isArray(data.records)) {
    fail(name, 'format', 'Not a verified catalogue file');
  }
  const ids = new Set();
  for (const record of data.records) {
    assertVerified(record);
    if (record.maker !== data.maker) fail(record.id, 'maker', 'Wrong maker for this file');
    if (ids.has(record.id)) fail(record.id, 'id', 'Duplicate ID');
    ids.add(record.id);
  }
  return data.records;
}
