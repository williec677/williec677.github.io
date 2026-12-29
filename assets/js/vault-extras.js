/* Wrist Check, the share card and the insurance PDF. Everything runs and stays in this browser. */
import { localDay, maskSerial, openExtras, withExtras, wearStats } from './vault-wear-log.js';
import { CARD_SIZES, drawShareCard } from './vault-share-card.js';
import { insurancePdf } from './vault-insurance.js';
import { eligiblePhoto, loadPhotoContext, loadPhotos, photoFor } from '../../watch-search/photos.js';

// Like the register, request every approved thumbnail together so no single request reveals which watches someone owns.
const thumbs = new Map();
function requestAllThumbs(data) {
  if (thumbs.size) return;
  for (const [id, photo] of Object.entries(data.photos)) {
    if (!eligiblePhoto(data, id) || thumbs.has(photo.thumb)) continue;
    thumbs.set(photo.thumb, fetch(photo.thumb, { mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(response => response.ok ? response.blob() : null)
      .then(blob => blob ? URL.createObjectURL(blob) : null).catch(() => null));
  }
}
async function privateThumb(watch, full = false) {
  const own = window.VaultOwnerPhotos;
  if (own?.has(watch.id)) return { src: full ? own.full(watch.id) : own.thumb(watch.id), credit: '', owner: true };
  const [data, context] = await Promise.all([loadPhotos(), loadPhotoContext().catch(() => undefined)]);
  const photo = photoFor(watch, data, context);
  if (!photo.matched) return null;
  requestAllThumbs(data);
  const src = await thumbs.get(photo.thumb);
  return src ? { src, credit: photo.credit, level: photo.level } : null;
}

const byId = id => document.getElementById(id);
const nameOf = watch => [watch.brand, watch.model].filter(Boolean).join(' ') || 'Unnamed watch';
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const shortDate = day => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(day + 'T00:00:00Z'));
const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function loadImage(src) {
  return new Promise(resolve => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function photosFor(watches) {
  const found = new Map();
  await Promise.all(watches.map(async watch => {
    try {
      const thumb = await privateThumb(watch, true);
      if (!thumb) return;
      const image = await loadImage(thumb.src);
      if (image) found.set(watch.id, { image, credit: thumb.credit, owner: !!thumb.owner });
    } catch { /* A missing photo leaves a plain tile. */ }
  }));
  return found;
}

function jpegOf(image) {
  // Fit the whole photo inside a square on white, so a tall or wide owner photo is never stretched.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 640;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 640, 640);
  const scale = Math.min(640 / image.width, 640 / image.height);
  const w = image.width * scale, h = image.height * scale;
  ctx.drawImage(image, (640 - w) / 2, (640 - h) / 2, w, h);
  const data = canvas.toDataURL('image/jpeg', 0.86);
  const binary = atob(data.slice(data.indexOf(',') + 1));
  return { bytes: Uint8Array.from(binary, char => char.charCodeAt(0)), width: 640, height: 640 };
}

// Placeholder for watches without a matched photo: a gold line watch on cream with the brand in small caps.
function placeholder(watch, size) {
  const box = el('span', null, 'wear-placeholder');
  box.setAttribute('aria-hidden', 'true');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('focusable', 'false');
  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  for (const [name, value] of Object.entries({ fill: 'none', stroke: '#A8905F', 'stroke-width': '2.4', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) g.setAttribute(name, value);
  const add = (tag, attrs) => { const node = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); g.append(node); };
  add('path', { d: 'M25 15l1.5-10h11L39 15M25 41l1.5 10h11L39 41' });
  add('circle', { cx: 32, cy: 28, r: 14 });
  add('circle', { cx: 32, cy: 28, r: 10.5, 'stroke-width': '1.2' });
  add('path', { d: 'M32 21v7l4.5 2.5', 'stroke-width': '1.6' });
  add('path', { d: 'M46 26h2.5v4H46', 'stroke-width': '1.8' });
  svg.append(g);
  const brand = (watch.brand || '').trim();
  box.append(svg, el('span', brand.length > 11 ? brand.slice(0, 10) + '\u2026' : brand, 'wear-placeholder-brand'));
  return box;
}

// The floating Add a watch button must never cover content. Hide it while the Wrist Check, share, insurance or backup sections are on screen.
function keepFloatClear() {
  const float = document.querySelector('.vault-float');
  if (!float || !window.IntersectionObserver) return;
  const targets = ['wrist-check', 'share-section', 'insurance-section', 'backup'].map(byId).filter(Boolean);
  const visible = new Set();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && !entry.target.hidden) visible.add(entry.target); else visible.delete(entry.target);
    }
    float.classList.toggle('vault-float-behind-extras', visible.size > 0);
  }, { rootMargin: '0px 0px -8% 0px' });
  targets.forEach(target => observer.observe(target));
}

const eyeIcon = () => {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '26');
  svg.setAttribute('height', '26');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const [tag, attrs] of [['path', { d: 'M1.5 12S5.5 5 12 5s10.5 7 10.5 7-4 7-10.5 7S1.5 12 1.5 12z' }], ['circle', { cx: 12, cy: 12, r: 3.2 }]]) {
    const node = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...attrs })) node.setAttribute(k, v);
    svg.append(node);
  }
  return svg;
};

export function vaultExtras({ status, beforeWrite, showRefusal, waitForLock }) {
  const storage = beforeWrite ? {
    getItem: key => localStorage.getItem(key),
    setItem: (key, value) => { beforeWrite(); localStorage.setItem(key, value); },
    removeItem: key => { beforeWrite(); localStorage.removeItem(key); }
  } : undefined;
  const store = openExtras(storage);
  const refusal = () => { try { beforeWrite?.(); return null; } catch (error) { return error; } };
  const guarded = (name, ...args) => {
    beforeWrite?.();
    try { return store[name](...args); }
    catch (error) { throw refusal() ?? error; }
  };
  const EXPORT_REFUSAL = 'Your Vault is protected. Open the app to export a backup.';
  // Share cards, the insurance PDF and serial reveal read private data, so they refuse while the Vault is protected.
  async function refuseOutput(message) {
    try {
      beforeWrite?.();
      await waitForLock?.();
      beforeWrite?.();
      return false;
    } catch (error) {
      if (error?.protectedVault && showRefusal) showRefusal(message);
      else status(error.message);
      return true;
    }
  }
  const report = error => {
    if (error?.protectedVault && showRefusal) showRefusal();
    else status(error.message);
  };
  const section = byId('wrist-check');
  const track = name => { try { window.collectorEvent?.(name, {}); } catch { /* Counting never blocks the Vault. */ } };
  const revealed = new Set();
  const cards = new Map();
  let watches = [];
  let lastCard = null;

  function renderWear() {
    const extras = store.load();
    const today = localDay();
    const stats = wearStats(extras, watches, today);
    const onToday = new Set(stats.today);
    section.hidden = !watches.length;
    const list = byId('wear-pick');
    list.replaceChildren(...watches.map(watch => {
      const item = el('li');
      const button = el('button', null, 'wear-button');
      button.type = 'button';
      button.dataset.wear = watch.id;
      button.setAttribute('aria-pressed', String(onToday.has(watch.id)));
      const art = placeholder(watch, 56);
      art.setAttribute('aria-hidden', 'true');
      button.append(art, el('span', nameOf(watch), 'wear-name'));
      if (onToday.has(watch.id)) button.append(el('span', 'On my wrist today', 'wear-tag'));
      item.append(button);
      privateThumb(watch).then(thumb => {
        if (!thumb || !art.isConnected) return;
        const img = el('img', null, thumb.owner ? 'wear-photo wear-owner' : 'wear-photo');
        img.alt = '';
        img.width = img.height = 56;
        img.src = thumb.src;
        art.replaceWith(img);
      }).catch(() => {});
      return item;
    }));
    const worn = watches.filter(watch => onToday.has(watch.id));
    byId('wear-today').textContent = worn.length ? 'Logged for today: ' + worn.map(nameOf).join(', ') + '. Tap a watch again to undo.'
      : 'Nothing logged today yet. One tap is all it takes.';
    const facts = [
      ['Current streak', plural(stats.streak, 'day')],
      ['Longest streak', plural(stats.longest, 'day')],
      ['Days logged', String(stats.daysLogged)],
      ['Most worn, last 30 days', stats.most ? stats.most.name + ' (' + plural(stats.most.count, 'day') + ')' : 'Log a few days to see this'],
      ['Least worn, last 30 days', stats.least ? stats.least.name + ' (' + plural(stats.least.count, 'day') + ')' : 'Log a few days to see this']
    ];
    byId('wear-stats').replaceChildren(...facts.map(([term, value]) => {
      const pair = el('div');
      pair.append(el('dt', term), el('dd', value));
      return pair;
    }));
    const resting = byId('wear-resting');
    resting.replaceChildren(...stats.resting.slice(0, 5).map(entry =>
      el('li', entry.name + (entry.last ? ': last worn ' + shortDate(entry.last) : ': not worn yet'))));
    byId('wear-resting-title').hidden = !stats.resting.length;
    return stats;
  }

  // Saved serial numbers show only their last 4 characters until the eye is tapped.
  function paintSerial(row, serial) {
    const input = row.querySelector('input');
    const eye = row.querySelector('button');
    const name = row.dataset.name;
    const shown = revealed.has(row.dataset.id);
    eye.hidden = !serial;
    eye.setAttribute('aria-pressed', String(shown));
    eye.setAttribute('aria-label', (shown ? 'Hide serial number for ' : 'Show serial number for ') + name);
    input.readOnly = !!serial && !shown;
    input.value = serial && !shown ? maskSerial(serial) : serial;
    input.setAttribute('aria-label', 'Serial number for ' + name + (serial && !shown ? ', hidden' : ''));
  }

  function renderInsurance() {
    const extras = store.load();
    const list = byId('insurance-serials');
    if ([...list.querySelectorAll('input')].some(input => input === document.activeElement)) return;
    list.replaceChildren(...watches.map(watch => {
      const row = el('div', null, 'serial-row');
      row.dataset.id = watch.id;
      row.dataset.name = nameOf(watch);
      const label = el('label', nameOf(watch));
      label.htmlFor = 'serial-' + watch.id;
      const field = el('div', null, 'serial-field');
      const input = el('input');
      input.id = 'serial-' + watch.id;
      input.maxLength = 40;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = 'Serial number (optional)';
      const eye = el('button', null, 'serial-eye');
      eye.type = 'button';
      eye.append(eyeIcon());
      field.append(input, eye);
      row.append(label, field);
      paintSerial(row, extras.serials[watch.id] || '');
      return row;
    }));
  }

  section.addEventListener('click', async event => {
    const button = event.target.closest('[data-wear]');
    if (!button) return;
    const id = button.dataset.wear;
    try {
      await waitForLock?.();
      const on = guarded('toggle', localDay(), id);
      renderWear();
      const watch = watches.find(item => item.id === id);
      status(on ? 'Wrist Check saved: ' + nameOf(watch) + '.' : 'Removed ' + nameOf(watch) + ' from today.');
      if (on) track('wrist_check_logged');
    } catch (error) { report(error); }
  });

  const serials = byId('insurance-serials');
  serials.addEventListener('change', async event => {
    const input = event.target.closest('input');
    const row = input?.closest('.serial-row');
    if (!row || input.readOnly) return;
    try {
      await waitForLock?.();
      const saved = guarded('serial', row.dataset.id, input.value);
      revealed.delete(row.dataset.id);
      paintSerial(row, saved.serials[row.dataset.id] || '');
      status('Serial number saved on this device.');
    } catch (error) {
      if (error?.protectedVault) paintSerial(row, store.load().serials[row.dataset.id] || '');
      report(error);
    }
  });
  serials.addEventListener('click', async event => {
    const eye = event.target.closest('.serial-eye');
    const row = eye?.closest('.serial-row');
    if (!row) return;
    const id = row.dataset.id;
    if (revealed.has(id)) {
      revealed.delete(id);
      paintSerial(row, store.load().serials[id] || '');
      return;
    }
    if (await refuseOutput()) return;
    if (refusal()) { report(refusal()); return; }
    revealed.add(id);
    paintSerial(row, store.load().serials[id] || '');
  });

  const sizes = { post: 'Post', story: 'Story' };
  async function buildCard(size) {
    const showValue = byId('share-values').checked;
    const stats = wearStats(store.load(), watches);
    const stat = stats.most ? 'Most worn this month: ' + stats.most.name : stats.streak > 1 ? 'Wrist Check streak: ' + stats.streak + ' days' : '';
    const key = JSON.stringify([size, showValue, stat, watches.map(w => [w.id, w.brand, w.model, showValue ? w.valuation : 0])]);
    if (cards.has(key)) return { blob: cards.get(key), key };
    const [photos, logo] = await Promise.all([photosFor(watches.slice(0, 6)), loadImage('/assets/img/brand/logo-mark.png')]);
    let value = '';
    if (showValue) {
      const valued = watches.filter(watch => Number.isSafeInteger(watch.valuation));
      if (valued.length) value = 'Estimated value ' + usd.format(valued.reduce((n, w) => n + w.valuation, 0) / 100);
    }
    const canvas = byId('share-canvas');
    drawShareCard(canvas, {
      size, watches, logo, value, stat: stat.length > 52 ? '' : stat,
      photos: new Map([...photos].map(([id, entry]) => [id, entry.image])),
      owners: new Set([...photos].filter(([, entry]) => entry.owner).map(([id]) => id)),
      credits: [...new Set([...photos.values()].filter(entry => !entry.owner).map(entry => entry.credit))]
    });
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw Error('Your card could not be made in this browser.');
    cards.clear();
    cards.set(key, blob);
    track('share_card_created');
    return { blob, key };
  }

  async function shareCard(size) {
    if (await refuseOutput(EXPORT_REFUSAL)) return;
    if (!watches.length) { status('Add a watch first, then make your card.'); return; }
    const buttons = [byId('share-post'), byId('share-story')];
    buttons.forEach(button => { button.disabled = true; });
    status('Making your ' + sizes[size].toLowerCase() + ' card.');
    try {
      const { blob } = await buildCard(size);
      if (await refuseOutput(EXPORT_REFUSAL)) return;
      const name = 'My-Vault-' + sizes[size] + '-MrTicTocTalk.png';
      lastCard = { blob, name };
      const preview = byId('share-preview');
      if (preview.src) URL.revokeObjectURL(preview.src);
      preview.width = CARD_SIZES[size].width;
      preview.height = CARD_SIZES[size].height;
      preview.src = URL.createObjectURL(blob);
      preview.dataset.size = size;
      byId('share-result').hidden = false;
      const file = new File([blob], name, { type: 'image/png' });
      if (!navigator.canShare?.({ files: [file] })) {
        save(blob, name);
        status('Your ' + sizes[size].toLowerCase() + ' card was saved to your downloads.');
        return;
      }
      try {
        await navigator.share({ files: [file], title: 'My Vault' });
        status('Shared.');
      } catch (error) {
        if (error?.name === 'AbortError') status('Sharing was cancelled. Your card is below.');
        else if (error?.name === 'NotAllowedError') status('Your card is ready. Tap ' + (size === 'story' ? 'Share Story' : 'Share Post') + ' again to share it.');
        else { save(blob, name); status('Sharing is not available here, so the card was saved to your downloads.'); }
      }
    } catch (error) { status(error.message || 'Your card could not be made.'); }
    finally { buttons.forEach(button => { button.disabled = false; }); }
  }
  byId('share-post').addEventListener('click', () => shareCard('post'));
  byId('share-story').addEventListener('click', () => shareCard('story'));
  byId('share-save').addEventListener('click', async () => {
    if (!lastCard || await refuseOutput(EXPORT_REFUSAL)) return;
    save(lastCard.blob, lastCard.name);
  });

  byId('insurance-pdf').addEventListener('click', async () => {
    if (await refuseOutput(EXPORT_REFUSAL)) return;
    if (!watches.length) { status('Add a watch first, then make your insurance PDF.'); return; }
    const button = byId('insurance-pdf');
    button.disabled = true;
    status('Making your insurance PDF.');
    try {
      const found = await photosFor(watches);
      const photos = new Map();
      for (const [id, entry] of found) {
        try { photos.set(id, { ...jpegOf(entry.image), credit: entry.credit, owner: entry.owner }); } catch { /* Leave this photo out. */ }
      }
      const today = localDay();
      const bytes = insurancePdf(watches, { serials: store.load().serials, photos, today });
      if (await refuseOutput(EXPORT_REFUSAL)) return;
      save(new Blob([bytes], { type: 'application/pdf' }), 'Watch-Insurance-Record-' + today + '.pdf');
      status('Your insurance PDF is downloading. Check your Downloads folder.');
      track('insurance_pdf_created');
    } catch (error) { status(error.message || 'The PDF could not be made.'); }
    finally { button.disabled = false; }
  });

  // Anonymous usage counts can be switched off here. The choice lives only in this browser.
  const optOut = byId('usage-counts');
  if (optOut) {
    optOut.checked = !window.collectorAnalytics?.optedOut();
    optOut.addEventListener('change', () => {
      window.collectorAnalytics?.setOptOut(!optOut.checked);
      status(optOut.checked ? 'Anonymous usage counts are on. Reload the page to start counting.' : 'Anonymous usage counts are off.');
    });
  }

  window.addEventListener('storage', event => {
    if (event.key === 'mrtictoctalk:vault-extras:v1' || event.key === null) { renderWear(); renderInsurance(); }
  });

  keepFloatClear();

  return {
    update(list) {
      watches = list;
      renderWear();
      renderInsurance();
      for (const id of ['share-section', 'insurance-section']) byId(id).hidden = !watches.length;
    },
    clear() {
      try { guarded('clear'); } catch (error) {
        report(error);
        if (error?.protectedVault) return;
      }
      revealed.clear();
      if (watches.length) { renderWear(); renderInsurance(); }
    },
    // The one Vault backup carries the Wrist Check days and serial numbers too.
    backupText: text => withExtras(text, store.load())
  };
}
