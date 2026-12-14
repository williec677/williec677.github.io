/* Wrist Check, the share card and the insurance PDF. Everything runs and stays in this browser. */
import { extrasText, localDay, mergeExtras, openExtras, parseExtrasBackup, wearStats } from './vault-wear-log.js';
import { drawShareCard } from './vault-share-card.js';
import { insurancePdf } from './vault-insurance.js';
import { eligiblePhoto, loadPhotoContext, loadPhotos, photoFor } from '../../watch-search/photos.js';

// Like the register, request every approved thumbnail together so no single request reveals which watches someone owns.
const thumbs = new Map();
function requestAllThumbs(data) {
  if (thumbs.size) return;
  for (const [id, photo] of Object.entries(data.photos)) {
    const makers = data.matches.filter(match => match.photo === id).map(match => match.maker)
      .concat(Object.keys(data.brands).filter(maker => data.brands[maker] === id));
    if (!makers.some(maker => eligiblePhoto(data, id, maker)) || thumbs.has(photo.thumb)) continue;
    thumbs.set(photo.thumb, fetch(photo.thumb, { mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(response => response.ok ? response.blob() : null)
      .then(blob => blob ? URL.createObjectURL(blob) : null).catch(() => null));
  }
}
async function privateThumb(watch) {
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
      const thumb = await privateThumb(watch);
      if (!thumb) return;
      const image = await loadImage(thumb.src);
      if (image) found.set(watch.id, { image, credit: thumb.credit });
    } catch { /* A missing photo leaves a plain tile. */ }
  }));
  return found;
}

function jpegOf(image) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 480;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 480, 480);
  ctx.drawImage(image, 0, 0, 480, 480);
  const data = canvas.toDataURL('image/jpeg', 0.86);
  const binary = atob(data.slice(data.indexOf(',') + 1));
  return { bytes: Uint8Array.from(binary, char => char.charCodeAt(0)), width: 480, height: 480 };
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

// The floating Add a watch button must never cover content. Hide it while the Wrist Check, share or insurance sections are on screen.
function keepFloatClear() {
  const float = document.querySelector('.vault-float');
  if (!float || !window.IntersectionObserver) return;
  const targets = ['wrist-check', 'share-section', 'insurance-section'].map(byId).filter(Boolean);
  const visible = new Set();
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting && !entry.target.hidden) visible.add(entry.target); else visible.delete(entry.target);
    }
    float.classList.toggle('vault-float-behind-extras', visible.size > 0);
  }, { rootMargin: '0px 0px -8% 0px' });
  targets.forEach(target => observer.observe(target));
}

export function vaultExtras({ status }) {
  const store = openExtras();
  const section = byId('wrist-check');
  let watches = [];
  let cardBlob = null;

  function renderWear() {
    const extras = store.load();
    const today = localDay();
    const stats = wearStats(extras, watches, today);
    section.hidden = !watches.length;
    const list = byId('wear-pick');
    list.replaceChildren(...watches.map(watch => {
      const item = el('li');
      const button = el('button', null, 'wear-button');
      button.type = 'button';
      button.dataset.wear = watch.id;
      button.setAttribute('aria-pressed', String(stats.today === watch.id));
      const art = placeholder(watch, 56);
      art.setAttribute('aria-hidden', 'true');
      button.append(art, el('span', nameOf(watch), 'wear-name'));
      if (stats.today === watch.id) button.append(el('span', 'On my wrist today', 'wear-tag'));
      item.append(button);
      privateThumb(watch).then(thumb => {
        if (!thumb || !art.isConnected) return;
        const img = el('img', null, 'wear-photo');
        img.alt = '';
        img.width = img.height = 56;
        img.src = thumb.src;
        art.replaceWith(img);
      }).catch(() => {});
      return item;
    }));
    const worn = watches.find(watch => watch.id === stats.today);
    byId('wear-today').textContent = worn ? 'Logged for today: ' + nameOf(worn) + '. Tap another watch to change it, or tap it again to undo.'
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

  function renderInsurance() {
    const extras = store.load();
    const list = byId('insurance-serials');
    const open = new Set([...list.querySelectorAll('input')].filter(input => input === document.activeElement).map(input => input.dataset.serial));
    if (open.size) return;
    list.replaceChildren(...watches.map(watch => {
      const label = el('label', nameOf(watch));
      const input = el('input');
      input.dataset.serial = watch.id;
      input.maxLength = 40;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = 'Serial number (optional)';
      input.value = extras.serials[watch.id] || '';
      label.append(input);
      return label;
    }));
  }

  section.addEventListener('click', event => {
    const button = event.target.closest('[data-wear]');
    if (!button) return;
    const today = localDay();
    const id = button.dataset.wear;
    const wasOn = button.getAttribute('aria-pressed') === 'true';
    try {
      store.wear(today, wasOn ? null : id);
      renderWear();
      const watch = watches.find(item => item.id === id);
      status(wasOn ? 'Removed today\'s Wrist Check.' : 'Wrist Check saved: ' + nameOf(watch) + '.');
    } catch (error) { status(error.message); }
  });

  byId('insurance-serials').addEventListener('change', event => {
    const input = event.target.closest('[data-serial]');
    if (!input) return;
    try {
      const saved = store.serial(input.dataset.serial, input.value);
      input.value = saved.serials[input.dataset.serial] || '';
      status('Serial number saved on this device.');
    } catch (error) { status(error.message); }
  });

  byId('share-make').addEventListener('click', async () => {
    if (!watches.length) { status('Add a watch first, then make your card.'); return; }
    const button = byId('share-make');
    button.disabled = true;
    status('Making your card.');
    try {
      const [photos, logo] = await Promise.all([photosFor(watches.slice(0, 6)), loadImage('/assets/img/brand/logo-mark.png')]);
      const stats = wearStats(store.load(), watches);
      let value = '';
      if (byId('share-values').checked) {
        const valued = watches.filter(watch => Number.isSafeInteger(watch.valuation));
        if (valued.length) value = 'Estimated value ' + usd.format(valued.reduce((n, w) => n + w.valuation, 0) / 100);
      }
      const stat = stats.most ? 'Most worn this month: ' + stats.most.name : stats.streak > 1 ? 'Wrist Check streak: ' + stats.streak + ' days' : '';
      const canvas = byId('share-canvas');
      drawShareCard(canvas, {
        watches, logo, value, stat: stat.length > 52 ? '' : stat,
        photos: new Map([...photos].map(([id, entry]) => [id, entry.image])),
        credits: [...new Set([...photos.values()].map(entry => entry.credit))]
      });
      cardBlob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!cardBlob) throw Error('Your card could not be made in this browser.');
      const preview = byId('share-preview');
      if (preview.src) URL.revokeObjectURL(preview.src);
      preview.src = URL.createObjectURL(cardBlob);
      byId('share-result').hidden = false;
      const file = new File([cardBlob], 'My-Vault-MrTicTocTalk.png', { type: 'image/png' });
      byId('share-go').hidden = !navigator.canShare?.({ files: [file] });
      status('Your card is ready. Tap Share or Save image.');
    } catch (error) { status(error.message || 'Your card could not be made.'); }
    finally { button.disabled = false; }
  });

  byId('share-go').addEventListener('click', async () => {
    if (!cardBlob) return;
    const file = new File([cardBlob], 'My-Vault-MrTicTocTalk.png', { type: 'image/png' });
    try { await navigator.share({ files: [file], title: 'My Vault' }); }
    catch (error) { if (error?.name !== 'AbortError') save(cardBlob, file.name); }
  });
  byId('share-save').addEventListener('click', () => { if (cardBlob) save(cardBlob, 'My-Vault-MrTicTocTalk.png'); });

  byId('insurance-pdf').addEventListener('click', async () => {
    if (!watches.length) { status('Add a watch first, then make your insurance PDF.'); return; }
    const button = byId('insurance-pdf');
    button.disabled = true;
    status('Making your insurance PDF.');
    try {
      const found = await photosFor(watches);
      const photos = new Map();
      for (const [id, entry] of found) {
        try { photos.set(id, { ...jpegOf(entry.image), credit: entry.credit }); } catch { /* Leave this photo out. */ }
      }
      const today = localDay();
      const bytes = insurancePdf(watches, { serials: store.load().serials, photos, today });
      save(new Blob([bytes], { type: 'application/pdf' }), 'Watch-Insurance-Record-' + today + '.pdf');
      status('Your insurance PDF is downloading. Check your Downloads folder.');
    } catch (error) { status(error.message || 'The PDF could not be made.'); }
    finally { button.disabled = false; }
  });

  byId('extras-export').addEventListener('click', () => {
    save(new Blob([extrasText(store.load())], { type: 'application/json' }), 'MrTicTocTalk-Wrist-Check.json');
    status('Your Wrist Check backup is downloading.');
  });
  byId('extras-import').addEventListener('change', async event => {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const incoming = parseExtrasBackup(await file.text());
      store.save(mergeExtras(store.load(), incoming));
      renderWear();
      renderInsurance();
      status('Wrist Check backup restored.');
    } catch (error) { status(error.message); }
    finally { event.target.value = ''; }
  });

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
      try { store.clear(); } catch (error) { status(error.message); }
      if (watches.length) { renderWear(); renderInsurance(); }
    }
  };
}

