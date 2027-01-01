// vault-app-file-version:54
// Builds the Google Shopping search behind "See current prices" so it targets the
// exact watch on the card: the reference number is required as an exact phrase,
// and the dial and metal of that configuration are added when they are known.

const clean = value => String(value ?? '').replace(/["\u201c\u201d]/g, ' ').replace(/\s+/g, ' ').trim();
const phrase = value => '"' + value + '"';
const norm = value => clean(value).toLowerCase().replace(/[^a-z0-9]/g, '');

const DIAL_COLOURS = ['mother-of-pearl', 'meteorite', 'champagne', 'chocolate', 'turquoise', 'lavender',
  'aubergine', 'pistachio', 'anthracite', 'burgundy', 'silver', 'salmon', 'slate', 'black', 'white',
  'blue', 'green', 'grey', 'gray', 'brown', 'pink', 'red', 'purple', 'orange', 'yellow', 'beige',
  'cream', 'ivory', 'bronze', 'olive', 'mint', 'coral', 'tiffany', 'ice blue', 'gold'];

// Short dial wording a listing is likely to use: the dial colour, plus diamonds when the dial has them.
export function dialTerms(dial) {
  const text = clean(dial).toLowerCase();
  if (!text) return [];
  const terms = [];
  const colour = DIAL_COLOURS.find(name => new RegExp('(^|[^a-z])' + name + '([^a-z]|$)').test(text));
  if (colour) terms.push(colour === 'gray' ? 'grey' : colour);
  if (/diamond/.test(text)) terms.push('diamond');
  return terms;
}

// Short metal wording. Two-tone Rolex "Rolesor" becomes the gold colour plus "two tone".
export function metalTerms(metal) {
  const text = clean(metal).toLowerCase();
  if (!text) return [];
  const twoTone = /rolesor|two[- ]tone|combination/.test(text);
  if (twoTone) {
    const gold = /everose/.test(text) ? 'everose' : /yellow/.test(text) ? 'yellow gold' : /white/.test(text) ? 'white gold' : '';
    return gold ? [gold, 'two tone'] : ['two tone'];
  }
  if (/platinum/.test(text)) return ['platinum'];
  if (/titanium/.test(text)) return ['titanium'];
  if (/bronze/.test(text)) return ['bronze'];
  if (/everose|rose gold|pink gold|sedna/.test(text)) return ['rose gold'];
  if (/yellow gold/.test(text)) return ['yellow gold'];
  if (/white gold/.test(text)) return ['white gold'];
  if (/gold/.test(text)) return ['gold'];
  if (/oystersteel|stainless|steel/.test(text)) return ['steel'];
  if (/ceramic/.test(text)) return ['ceramic'];
  if (/carbon/.test(text)) return ['carbon'];
  return [];
}

// watch: the saved collection, wishlist or preview item.
// record: the exact catalogue record for that watch, when one is known.
// nicknames: watch-search/lookup/nicknames.json, used only for references the catalogue does not list.
export function priceSearch(watch = {}, record = null, nicknames = []) {
  const specs = watch.specs ?? {};
  const brand = clean(watch.brand ?? watch.maker);
  const model = clean(watch.model || watch.collection || record?.model);
  const reference = clean(watch.reference);
  const dial = record?.dial || specs.dial;
  const metal = record?.metal || specs.metal;
  const terms = [];
  const push = value => { if (value && !terms.some(t => t.toLowerCase() === value.toLowerCase())) terms.push(value); };

  if (brand) push(phrase(brand));
  if (reference) {
    push(phrase(reference));
    if (model && norm(model) !== norm(reference) && !norm(model).includes(norm(reference))) push(model);
  } else if (model) {
    // No reference saved: the model name is the most specific identity available.
    push(phrase(model));
  }

  const dialWords = dialTerms(dial);
  const metalWords = metalTerms(metal);
  for (const word of [...dialWords, ...metalWords]) push(word);

  // A reference the catalogue does not carry (for example a discontinued 16710) can
  // cover more than one bezel. If the owner named the version (Coke, Pepsi...) in the
  // model, collection or notes, keep that name in the search.
  if (reference && Array.isArray(nicknames)) {
    const said = clean([watch.model, watch.collection, watch.notes].filter(Boolean).join(' ')).toLowerCase();
    for (const entry of nicknames) {
      if (brand && entry.maker && norm(entry.maker) !== norm(brand)) continue;
      const name = clean(entry.nickname).toLowerCase();
      const inModel = model.toLowerCase().includes(name);
      if (name && !inModel && new RegExp('(^|[^a-z])' + name.replace(/[- ]/g, '[- ]') + '([^a-z]|$)').test(said)) push(entry.nickname);
    }
  }

  return {
    query: terms.join(' '),
    exact: Boolean(reference),
    reference,
    dial: dialWords.join(' '),
    metal: metalWords.join(' ')
  };
}

export const priceSearchUrl = search => 'https://www.google.com/search?tbm=shop&q=' + encodeURIComponent(search.query);
