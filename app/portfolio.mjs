import { supportLock } from './vault-security-gate.js';
import { openCollection, today } from '../watch-search/collection-store.js';
import { formatValue } from './values.mjs';

export const PREFS = 'mrtictoctalk:app-prefs:v1';
export const HISTORY = 'mrtictoctalk:app-value-history:v1';
export const BINDERS = 'mrtictoctalk:app-binders:v1';
const DAY = 86400000;
const MAX_POINTS = 1827;

export function readLocal(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; }
  catch { return fallback; }
}

export async function savePreference(key, value) {
  try { await supportLock(() => localStorage.setItem(PREFS, JSON.stringify({ ...readLocal(PREFS, {}), [key]: value }))); }
  catch { /* The preference is still usable in this session. */ }
}

export function normalizeHistory(points) {
  const days = new Map();
  for (const point of Array.isArray(points) ? points : []) {
    const { date, total_cents, count } = point ?? {};
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || date > today()) continue;
    const parsed = new Date(date);
    if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) continue;
    if (!(Number.isSafeInteger(total_cents) && total_cents >= 0 ||
      typeof total_cents === 'string' && /^\d{1,30}$/.test(total_cents))) continue;
    if (!Number.isSafeInteger(count) || count < 0) continue;
    days.set(date, { date, total_cents, count });
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-MAX_POINTS);
}

export function snapshot(total, count) {
  const date = today();
  const points = normalizeHistory(readLocal(HISTORY, []));
  const cents = total ?? 0n;
  const last = points.at(-1);
  if (!count && !last) return points;
  if (last?.date === date && BigInt(last.total_cents) === cents && last.count === count) return points;
  const updated = [...points.filter(point => point.date !== date),
    { date, total_cents: cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : String(cents), count }]
    .slice(-MAX_POINTS);
  // Render immediately, but never overwrite a history changed while queued.
  supportLock(() => {
    const live = normalizeHistory(readLocal(HISTORY, []));
    if (JSON.stringify(live) === JSON.stringify(points)) localStorage.setItem(HISTORY, JSON.stringify(updated));
  }).catch(() => { /* Keep the current point visible when storage is full. */ });
  return updated;
}

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function normalizeBinders(value, watchIds) {
  const ids = new Set();
  const binders = (Array.isArray(value?.binders) ? value.binders : []).filter(binder => {
    if (typeof binder?.id !== 'string' || !idPattern.test(binder.id) || typeof binder.name !== 'string' ||
      !binder.name.trim() || binder.name.length > 60 || typeof binder.created !== 'string' || ids.has(binder.id)) return false;
    ids.add(binder.id);
    return true;
  }).map(({ id, name, created }) => ({ id, name, created }));
  const assign = Object.create(null);
  for (const [id, binder] of Object.entries(value?.assign ?? {})) {
    if (watchIds.has(id) && ids.has(binder)) assign[id] = binder;
  }
  return { binders, assign };
}

export function backupPortfolio(watches, read = readLocal) {
  return {
    value_history: normalizeHistory(read(HISTORY, [])),
    binders: normalizeBinders(read(BINDERS, {}), new Set(watches.map(watch => watch.id)))
  };
}

export function restorePortfolio({ value_history, binders }, watches, storage = localStorage) {
  if (value_history !== undefined) {
    const points = normalizeHistory([...normalizeHistory(value_history), ...normalizeHistory(readLocal(HISTORY, []))]);
    storage.setItem(HISTORY, JSON.stringify(points));
  }
  if (binders !== undefined) {
    // The caller holds the supporting data lock. Photo preparation may
    // have allowed another tab to add a watch and assign it to a binder.
    const live = openCollection(storage).load();
    if (live.error) throw Error(live.error);
    const watchIds = new Set([...watches, ...live.watches].map(watch => watch.id));
    const saved = normalizeBinders(readLocal(BINDERS, {}), watchIds);
    const incoming = normalizeBinders(binders, watchIds);
    const merged = normalizeBinders({
      binders: [...saved.binders, ...incoming.binders], assign: { ...incoming.assign, ...saved.assign }
    }, watchIds);
    storage.setItem(BINDERS, JSON.stringify(merged));
  }
}

export const signedValue = cents => (cents < 0n ? '−' : '+') + formatValue(cents < 0n ? -cents : cents);

export function renderChart(points, range, elements) {
  const { chart, line, area, marker, readout, change } = elements;
  const cutoff = new Date(today() + 'T00:00:00Z').getTime() - range * DAY;
  const visible = points.filter(point => range === Infinity || new Date(point.date).getTime() >= cutoff);
  const dateText = date => new Intl.DateTimeFormat('en-US', {
    month: 'short', day: 'numeric', timeZone: 'UTC'
  }).format(new Date(date));
  const first = visible[0], last = visible.at(-1);
  const start = first ? BigInt(first.total_cents) : 0n;
  const delta = last ? BigInt(last.total_cents) - start : 0n;
  const percent = start ? ' (' + (delta >= 0n ? '+' : '−') +
    (Math.abs(Number(delta) / Number(start)) * 100).toFixed(1) + '%)' : '';
  change.textContent = visible.length > 1
    ? signedValue(delta) + percent + ' since ' + dateText(first.date)
    : 'Value history starts today';
  change.dataset.trend = visible.length < 2 || delta === 0n ? '' : delta > 0n ? 'up' : 'down';
  const values = visible.map(point => Number(point.total_cents));
  const min = Math.min(...values), max = Math.max(...values);
  const span = first ? new Date(last.date) - new Date(first.date) : 0;
  const coords = visible.map((point, index) => [
    span ? 8 + 344 * (new Date(point.date) - new Date(first.date)) / span : 180,
    max > min ? 100 - 86 * (values[index] - min) / (max - min) : 56
  ]);
  const path = coords.length > 1 ? coords.map(([x, y]) => x + ',' + y).join(' ') : '8,56 352,56';
  line.setAttribute('points', path);
  area.setAttribute('points', '8,116 ' + path + ' 352,116');
  let index = visible.length - 1, pointer;
  function show() {
    const point = visible[index];
    if (!point) return;
    const [x, y] = coords[index];
    marker.setAttribute('cx', x);
    marker.setAttribute('cy', y);
    marker.style.opacity = 1;
    readout.textContent = dateText(point.date) + ' · ' + formatValue(point.total_cents);
  }
  function reset() {
    readout.textContent = '';
    marker.style.opacity = 0;
  }
  reset();
  chart.tabIndex = visible.length ? 0 : -1;
  chart.onpointerdown = event => {
    if (!visible.length) return;
    pointer = event.pointerId;
    chart.setPointerCapture(pointer);
    chart.onpointermove(event);
  };
  chart.onpointermove = event => {
    if (pointer !== event.pointerId) return;
    const box = chart.getBoundingClientRect();
    const x = (event.clientX - box.left) * 360 / box.width;
    index = coords.reduce((best, [at], i) =>
      Math.abs(at - x) < Math.abs(coords[best][0] - x) ? i : best, 0);
    show();
  };
  chart.onlostpointercapture = () => { pointer = undefined; };
  chart.onfocus = show;
  chart.onblur = reset;
  chart.onkeydown = event => {
    if (!visible.length || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    index = Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)));
    show();
  };
}
