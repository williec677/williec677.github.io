/* Wrist Check per owned watch and Pokemon-style brand progress. Wear days live in the shared
   Wrist Check log (assets/js/vault-wear-log.js), which the main Vault JSON backup already carries. */
import { make } from '../watch-search/collection-actions.js';
import { daysBetween, localDay, openExtras } from '../assets/js/vault-wear-log.js';
import { exactRecord } from '../watch-search/photos.js';

const byId = id => document.getElementById(id);
let extras, wear = {}, rerender = () => {}, catalogueOf = () => null, browse = () => {};
let allBrands = false;

// Every day this watch was logged, newest first, with no repeats and nothing after today.
export function wearDates(data, id, today = localDay()) {
  const days = Object.entries(data?.wear ?? {})
    .filter(([day, ids]) => day <= today && Array.isArray(ids) && ids.includes(id)).map(([day]) => day);
  return [...new Set(days)].sort().reverse();
}

export function wearLabel(dates, today = localDay()) {
  if (!dates.length) return 'Not worn yet';
  const ago = daysBetween(dates[0], today);
  return 'Worn ' + dates.length + '× · ' + (ago <= 0 ? 'Today' : ago === 1 ? 'Yesterday' : ago + 'd ago');
}

// Most worn first or least worn first; ties go to the watch worn longest ago, then by name.
export function sortByWear(entries, datesOf, direction, nameOf) {
  const sign = direction === 'least' ? -1 : 1;
  return [...entries].sort((a, b) => {
    const x = datesOf(a.watch.id), y = datesOf(b.watch.id);
    return sign * (y.length - x.length) || (x[0] ?? '').localeCompare(y[0] ?? '') ||
      nameOf(a.watch).localeCompare(nameOf(b.watch));
  });
}

// Owned watches per brand against that brand's catalogue size, most owned first.
export function brandProgress(watches, catalogue) {
  const totals = new Map(catalogue.index.brands.map(brand => [brand.name, brand.count]));
  const owned = new Map();
  for (const watch of watches) {
    const brand = exactRecord(watch, catalogue)?.maker ?? String(watch.brand ?? '').trim();
    const name = totals.has(brand) ? brand : [...totals.keys()].find(key => key.toLowerCase() === brand.toLowerCase());
    if (name) owned.set(name, (owned.get(name) ?? 0) + 1);
  }
  return [...owned].map(([brand, count]) => ({ brand, owned: count, total: totals.get(brand) }))
    .sort((a, b) => b.owned - a.owned || a.brand.localeCompare(b.brand));
}

export function setupWrist(options) {
  ({ rerender, catalogue: catalogueOf, browse } = options);
  extras = openExtras();
  wear = extras.load().wear;
  addEventListener('storage', () => rerender());
}

export const refreshWear = () => { if (extras) wear = extras.load().wear; };

const datesOf = id => wearDates({ wear }, id);

function toggle(id) {
  try {
    const on = extras.toggle(localDay(), id);
    wear = extras.load().wear;
    rerender();
    document.querySelector('[data-worn="' + id + '"]')?.focus({ preventScroll: true });
    byId('status').textContent = on ? 'Wrist Check saved for today.' : 'Removed today from this watch.';
  } catch (error) { byId('status').textContent = error.message; }
}

function wornButton(id) {
  const on = datesOf(id).includes(localDay());
  const control = make('button', on ? 'Worn Today ✓' : 'Worn Today', 'worn-toggle');
  control.type = 'button';
  control.dataset.worn = id;
  control.setAttribute('aria-pressed', String(on));
  control.addEventListener('click', () => toggle(id));
  return control;
}

export function decorateCard(li, watch, name) {
  const dates = datesOf(watch.id);
  const badge = make('span', wearLabel(dates), 'wear-badge' + (dates.length ? '' : ' none'));
  li.querySelector('.tile-copy').append(badge);
  li.append(wornButton(watch.id, name));
}

export function detailWrist(watch, name) {
  const box = make('div', undefined, 'detail-wrist');
  const dates = datesOf(watch.id);
  box.append(wornButton(watch.id, name), make('span', wearLabel(dates), 'wear-badge' + (dates.length ? '' : ' none')));
  return box;
}

export function sortOwned(entries, sort, nameOf) {
  return sort === 'most-worn' || sort === 'least-worn'
    ? sortByWear(entries, datesOf, sort === 'least-worn' ? 'least' : 'most', nameOf) : null;
}

export function renderWristHome(watches) {
  const root = byId('brand-sets');
  const catalogue = catalogueOf();
  root.hidden = !watches.length;
  if (root.hidden) { root.replaceChildren(); return; }
  const today = localDay();
  const month = today.slice(0, 7);
  const ids = new Set(watches.map(watch => watch.id));
  let monthCount = 0, todayCount = 0;
  for (const [day, list] of Object.entries(wear)) {
    if (day > today || !day.startsWith(month)) continue;
    const count = list.filter(id => ids.has(id)).length;
    monthCount += count;
    if (day === today) todayCount = count;
  }
  const stat = make('p', 'Wrist checks this month: ' + monthCount + (todayCount ? ' · Worn today: ' + todayCount : ''), 'wear-stat');
  const rows = catalogue ? brandProgress(watches, catalogue) : [];
  const shown = allBrands ? rows : rows.slice(0, 6);
  const list = make('ul', undefined, 'brand-sets');
  for (const { brand, owned, total } of shown) {
    const item = make('li');
    const control = make('button', undefined, 'brand-set');
    control.type = 'button';
    control.dataset.setBrand = brand;
    control.setAttribute('aria-label', brand + ': ' + owned + ' of ' + total + ' owned. Browse ' + brand);
    const bar = make('progress');
    bar.max = total;
    bar.value = Math.min(owned, total);
    bar.setAttribute('aria-hidden', 'true');
    bar.tabIndex = -1;
    control.append(make('span', brand + ' · ' + owned + ' of ' + total.toLocaleString('en'), 'brand-set-label'), bar);
    control.addEventListener('click', () => browse(brand));
    item.append(control);
    list.append(item);
  }
  const heading = make('h2', 'Brand progress');
  heading.id = 'brand-sets-title';
  const parts = [heading, stat];
  if (rows.length) parts.push(list);
  if (rows.length > 6) {
    const more = make('button', allBrands ? 'Show fewer brands' : 'Show all ' + rows.length + ' brands', 'text-button');
    more.type = 'button';
    more.addEventListener('click', () => { allBrands = !allBrands; renderWristHome(watches); });
    parts.push(more);
  }
  root.replaceChildren(...parts);
}
