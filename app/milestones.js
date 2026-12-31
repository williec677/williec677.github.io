// vault-app-file-version:54
/* Pokemon-style Collector Badges. Loaded only after the collector has an owned watch or a Wishlist
   watch, so it adds nothing to an empty first visit. Every badge uses saved collection, Wishlist,
   Wrist Check and backup state only. */

const distinctBrands = brands => new Set(brands.map(brand => String(brand ?? '').trim().toLocaleLowerCase()).filter(Boolean)).size;

// watches: owned watches. matchedBrands: brand names of owned watches matched to a catalogue record.
// wishlist: saved Wishlist watches. wristDays: distinct days with a Wrist Check on an owned watch.
export function collectorBadges({ watches = [], matchedBrands = [], wishlist = [], wristDays = 0, backedUp = false } = {}) {
  const owned = watches.length;
  const brands = distinctBrands(matchedBrands);
  const targeted = wishlist.filter(watch => Number.isSafeInteger(watch?.target)).length;
  const badge = (id, name, goal, value, unit) => ({
    id, name, goal, value: Math.min(value, goal), unlocked: value >= goal,
    progress: value >= goal ? 'Unlocked' : Math.min(value, goal) + ' of ' + goal + (unit ? ' ' + unit : '')
  });
  return [
    badge('first-watch', 'First Watch', 1, owned, owned === 1 ? 'watch' : 'watches'),
    badge('rotation', '3 Watch Rotation', 3, owned, 'watches'),
    badge('multi-brand', 'Multi Brand Collector', 3, brands, 'brands'),
    badge('wrist-regular', 'Wrist Regular', 3, wristDays, 'days'),
    badge('wishlist-hunter', 'Wishlist Hunter', 1, targeted, 'target'),
    badge('five-box', '5 Watch Box', 5, owned, 'watches'),
    badge('backed-up', 'Vault Backed Up', 1, backedUp && owned ? 1 : 0, '')
  ];
}

// Distinct days on which at least one of the given owned watches was logged.
export function wristDayCount(wear, ownedIds) {
  const ids = new Set(ownedIds);
  return Object.entries(wear ?? {}).filter(([, list]) => Array.isArray(list) && list.some(id => ids.has(id))).length;
}

const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};

export function renderMilestones(root, badges) {
  const unlocked = badges.filter(badge => badge.unlocked).length;
  const heading = make('div', undefined, 'section-heading');
  heading.append(make('h2', 'Collector Badges'), make('span', unlocked + ' of ' + badges.length + ' unlocked', 'count-pill'));
  heading.firstChild.id = 'milestones-title';
  const strip = make('ul', undefined, 'milestone-strip');
  strip.setAttribute('aria-label', 'Collector badges');
  for (const badge of badges) {
    const item = make('li', undefined, 'milestone');
    item.dataset.badge = badge.id;
    item.dataset.unlocked = String(badge.unlocked);
    const meter = make('progress');
    meter.max = badge.goal;
    meter.value = badge.value;
    meter.setAttribute('aria-label', badge.name + ' progress');
    item.append(make('span', badge.unlocked ? '★' : '☆', 'milestone-star'), make('strong', badge.name),
      meter, make('span', badge.progress, 'milestone-progress'));
    item.firstChild.setAttribute('aria-hidden', 'true');
    strip.append(item);
  }
  root.replaceChildren(heading, strip);
}
