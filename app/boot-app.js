// Lightweight cold-boot shell for Collector's Vault.
// Returning, populated, wishlist, or passphrase-protected visits immediately load ./app.js.
// Empty cold visits render Home and answer a cold Find a Watch search directly from search-router.json
// plus the 1-2 routed brand shards (falling back to ./split-search.mjs for brand/model/nickname/fuzzy queries)
// without downloading the full collection/detail/backup/security UI before first results paint.
const SEALED_KEYS = ['mrtictoctalk:vault-sealed:v1', 'mrtictoctalk:vault-sealed-staging:v1'];
const COLLECTION_KEYS = ['mrtictoctalk:collection:v1', 'mrtictoctalk:/collector-vault/:v2', 'mrtictoctalk:my-collection'];
const LEGACY_PREFIX = 'mrtictoctalk:/collector-vault/:v1:';
const WISHLIST_KEY = 'mrtictoctalk:app-wishlist:v1';
const PREFS_KEY = 'mrtictoctalk:app-prefs:v1';
// Binders, value history, wear log, recovery copies and lock settings also mean this device already has Vault data.
const OTHER_STATE_KEYS = [
  'mrtictoctalk:app-binders:v1', 'mrtictoctalk:app-value-history:v1', 'mrtictoctalk:vault-extras:v1',
  'mrtictoctalk:app-before-replace:v1', 'mrtictoctalk:collection:v1:legacy-backup',
  'mrtictoctalk:vault-lock-settings:v1', 'mrtictoctalk:app-dismissed-ownership:v1'
];

function hasExistingVaultState() {
  try {
    for (const k of SEALED_KEYS) if (localStorage.getItem(k) !== null) return true;
    for (const k of COLLECTION_KEYS) if (localStorage.getItem(k)) return true;
    for (const k of OTHER_STATE_KEYS) if (localStorage.getItem(k)) return true;
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i)?.startsWith(LEGACY_PREFIX)) return true;
    }
    const wishRaw = localStorage.getItem(WISHLIST_KEY);
    if (wishRaw) {
      const parsed = JSON.parse(wishRaw);
      const list = Array.isArray(parsed) ? parsed : parsed?.watches;
      if (Array.isArray(list) && list.length > 0) return true;
    }
  } catch { return true; }
  return false;
}

// TOP_WRITE_BLOCK: one synchronous write block before any async step, erase resume included.
// It is held until the store reports unlocked or plain, or until startup ends on a Vault with no sealed copy.
let bootTopTimer = null;
function sealedCopyPresent() {
  try { return SEALED_KEYS.some(k => localStorage.getItem(k) !== null); } catch { return true; }
}
function eraseMarkerPresent() {
  try { return localStorage.getItem('mrtictoctalk:app-erase-pending:v1') === '1'; } catch { return false; }
}
const bootBlockedAtTop = sealedCopyPresent();
if (bootBlockedAtTop) {
  blockBootWrites();
  bootTopTimer = setTimeout(() => { bootTopTimer = null; showBootFailure(); }, 10000);
  // Keep the app hidden from the first moment, including while the version check and erase resume run.
  if (typeof document !== 'undefined') {
    const hideNow = () => {
      if (globalThis.__vaultSecurityReady || !getWriteGuard().owners.has('boot')) return;
      const main = document.querySelector('main');
      if (main) { main.hidden = true; main.inert = true; }
      const nav = document.querySelector('.tab-bar');
      if (nav) { nav.hidden = true; nav.inert = true; }
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hideNow, { once: true });
    else hideNow();
  }
}
function releaseBootBlockIfPlain() {
  if (sealedCopyPresent()) return false;
  removeBootWriteGuard();
  if (bootTopTimer !== null) { clearTimeout(bootTopTimer); bootTopTimer = null; }
  hideBootFailure(true);
  return true;
}

let pendingTab = null;
const captureBootTab = event => {
  const control = event.target?.closest?.('[data-open]');
  if (control?.dataset?.open) pendingTab = control.dataset.open;
};
document.addEventListener('click', captureBootTab, true);

let vaultReadyResolve;
const vaultReady = new Promise(resolve => { vaultReadyResolve = resolve; });
function startVaultCoordination() {
  import('./vault-exclusive.js').then(async mod => {
    await mod.joinVault();
    mod.removeLeftoverSpaceCheck();
  }).catch(error => {
    console.warn('Vault tab coordination could not start:', error?.message ?? error);
  }).then(() => vaultReadyResolve());
}

// After Erase All the Vault is empty, so the full app may not load on this reload.
// Show the erase result here once, so the person always sees that everything was erased.
try {
  if (sessionStorage.getItem('vaultErased') === '1') {
    sessionStorage.removeItem('vaultErased');
    const text = "All Collector's Vault data on this device was permanently erased. Downloaded backup files outside the app were not changed.";
    const show = () => {
      const status = document.getElementById('status');
      if (status) status.textContent = text;
      const feedback = document.getElementById('erase-feedback');
      if (feedback) feedback.textContent = text;
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', show, { once: true }); else show();
  }
} catch { /* The empty Vault still shows. */ }

let bootFailureShown = false;
function getWriteGuard() {
  if (globalThis.__vaultWriteGuard) return globalThis.__vaultWriteGuard;
  const owners = new Set();
  let bypassCaptured = false;
  let outerPhase = false;
  const err = () => Error('Your Vault could not finish opening. Reload to try again.');
  const mark = '__vaultLoadGuard';
  function wrapGuarded(proto, method, block) {
    const current = proto[method];
    if (typeof current !== 'function' || current[mark]) return;
    const orig = current[mark] ? current : current;
    const wrapped = function (...args) {
      if (block(this) && !(bypassCaptured && wrapped.allowBypass)) throw err();
      return current.apply(this, args);
    };
    wrapped[mark] = true;
    wrapped.allowBypass = !outerPhase && method !== 'deleteDatabase';
    wrapped.__vaultLoadGuardOrig = current;
    proto[method] = wrapped;
  }
  function reapply() {
    try {
      const storage = globalThis.localStorage;
      if (storage) {
        const proto = Object.getPrototypeOf(storage);
        for (const method of ['setItem', 'removeItem', 'clear']) {
          wrapGuarded(proto, method, target => owners.size > 0 && target === globalThis.localStorage);
        }
      }
    } catch { /* Storage unavailable. */ }
    try {
      if (globalThis.IDBObjectStore?.prototype) {
        for (const method of ['put', 'add', 'delete', 'clear']) {
          wrapGuarded(globalThis.IDBObjectStore.prototype, method, () => owners.size > 0);
        }
      }
      if (globalThis.IDBFactory?.prototype?.deleteDatabase) {
        wrapGuarded(globalThis.IDBFactory.prototype, 'deleteDatabase', () => owners.size > 0);
      }
    } catch { /* IndexedDB unavailable. */ }
  }
  reapply();
  const guard = {
    owners,
    acquire(id) { owners.add(id); reapply(); },
    allowOlderStoreWrites() {
      bypassCaptured = true;
      outerPhase = true;
      const tighten = (proto, method) => {
        const fn = proto?.[method];
        if (typeof fn === 'function' && fn[mark] && method !== 'deleteDatabase') fn.allowBypass = false;
      };
      try {
        const proto = Object.getPrototypeOf(globalThis.localStorage);
        for (const method of ['setItem', 'removeItem', 'clear']) tighten(proto, method);
      } catch { /* Storage unavailable. */ }
      try {
        if (globalThis.IDBObjectStore?.prototype) {
          for (const method of ['put', 'add', 'delete', 'clear']) tighten(globalThis.IDBObjectStore.prototype, method);
        }
      } catch { /* IndexedDB unavailable. */ }
      reapply();
    },
    release(id) { owners.delete(id); },
    active() { return owners.size > 0; },
    reapply() { reapply(); }
  };
  globalThis.__vaultWriteGuard = guard;
  return guard;
}
function blockBootWrites() { getWriteGuard().acquire('boot'); }
function removeBootWriteGuard() { getWriteGuard().release('boot'); }
function hideBootFailure(force = false) {
  if (!bootFailureShown || globalThis.__vaultAppBootFailed) return;
  if (!force && getWriteGuard().active()) return;
  bootFailureShown = false;
  if (typeof document === 'undefined') return;
  for (const el of document.querySelectorAll('[data-vault-boot-error]')) el.remove();
  const main = document.querySelector('main');
  if (main) { main.hidden = false; main.inert = false; }
  const nav = document.querySelector('.tab-bar');
  if (nav) { nav.hidden = false; nav.inert = false; }
}

function showBootFailure() {
  bootFailureShown = true;
  blockBootWrites();
  if (typeof document === 'undefined') return;
  const render = () => {
    if (document.querySelector('[data-vault-boot-error]')) return;
    document.getElementById('vault-lock-screen')?.remove();
    const main = document.querySelector('main');
    if (main) { main.hidden = true; main.inert = true; }
    const nav = document.querySelector('.tab-bar');
    if (nav) { nav.hidden = true; nav.inert = true; }
    const box = document.createElement('div');
    box.id = 'vault-boot-error';
    box.dataset.vaultBootError = '1';
    box.className = 'vault-lock-screen surface';
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');
    const h = document.createElement('h2');
    h.textContent = "Collector's Vault";
    const p = document.createElement('p');
    p.textContent = 'Your Vault could not finish opening. Your watches are still saved. Reload to try again.';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'vault-boot-reload';
    btn.className = 'primary';
    btn.textContent = 'Reload';
    btn.addEventListener('click', () => location.reload());
    box.append(h, p, btn);
    document.body?.append(box);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', render, { once: true });
  else render();
}

const BOOT_RETRY_KEY = 'vaultBootRetry';
const BOOT_RETRY_MARK = 'vaultBootRetry=1';
function clearBootRetry() {
  try { sessionStorage.removeItem(BOOT_RETRY_KEY); } catch { /* Optional. */ }
  try {
    if (typeof globalThis.name === 'string' && globalThis.name.includes(BOOT_RETRY_MARK)) {
      globalThis.name = globalThis.name.replace(BOOT_RETRY_MARK, '').trim();
    }
  } catch { /* Optional. */ }
}

// Fresh copies are downloaded past the service worker (?v=VERSION bypasses it) and hash checked;
// a failed download, hash mismatch or timeout before writing leaves the saved app files untouched.
// If a cache write fails partway, earlier copies are restored; only if restoring also fails is
// that version's saved shell cache deleted so a mixed set cannot load.
const SHELL_REFRESH_TIMEOUT_MS = 6000;
async function refreshShellFromNetwork() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (!globalThis.caches?.open || !globalThis.crypto?.subtle) return;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  let timer = null;
  let timedOut = false;
  const timeout = new Promise(resolve => { timer = setTimeout(() => { timedOut = true; try { controller?.abort(); } catch {} resolve(null); }, SHELL_REFRESH_TIMEOUT_MS); });
  let fetched = null;
  try {
    // The timeout only covers downloading and checking. A timeout here changes nothing.
    const pending = refreshShellOnce(controller?.signal);
    pending.catch(() => {});
    fetched = await Promise.race([pending, timeout]);
  } catch { fetched = null; /* Keep the saved copy. */ }
  finally { if (timer !== null) { clearTimeout(timer); timer = null; } }
  if (timedOut || !fetched) return;
  // Every file is fetched and checked. Finish the cache writes before the caller reloads.
  try { await writeVerifiedShell(fetched); } catch { /* The earlier saved copies were put back. */ }
}
async function refreshShellOnce(signal) {
  const opts = { cache: 'reload', credentials: 'omit', signal };
  const swRes = await fetch('/app/sw.js', opts);
  if (!swRes.ok) return null;
  const swText = await swRes.text();
  const version = /const VERSION = (\d+);/.exec(swText)?.[1];
  const hashBlock = /const PRECACHE_HASHES = \{([\s\S]*?)\};/.exec(swText)?.[1];
  if (!version || !hashBlock) return null;
  const hashes = [...hashBlock.matchAll(/'([^']+)'\s*:\s*'([0-9a-f]{64})'/g)].map(m => [m[1], m[2]]);
  if (!hashes.length) return null;
  const shellName = 'mrtictoctalk-vault-app-shell-' + version;
  if (!(await caches.keys()).includes(shellName)) return null;
  const hex = async buf => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), b => b.toString(16).padStart(2, '0')).join('');
  const verified = await Promise.all(hashes.map(async ([file, expected]) => {
    const res = await fetch(file + '?v=' + version, opts);
    if (!res.ok) throw Error('refresh failed: ' + file);
    const buf = await res.arrayBuffer();
    if (await hex(buf) !== expected) throw Error('refresh hash mismatch: ' + file);
    return [file, buf, res.headers.get('content-type') || 'application/octet-stream'];
  }));
  const home = await fetch('/app/?v=' + version, opts);
  if (!home.ok) return null;
  const homeText = await home.text();
  if (!homeText.includes('data-vault-shell="' + version + '"')) return null;
  const obs = await fetch('/app/observations.json?v=' + version, opts);
  if (!obs.ok) return null;
  const obsText = await obs.text();
  JSON.parse(obsText);
  return { shellName, verified, homeText, obsText };
}
async function writeVerifiedShell({ shellName, verified, homeText, obsText }) {
  const cache = await caches.open(shellName);
  const entries = [
    ...verified.map(([file, buf, type]) => [file, buf, type]),
    ['/app/', ((u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength))(new TextEncoder().encode(homeText)), 'text/html; charset=utf-8'],
    ['/app/observations.json', ((u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength))(new TextEncoder().encode(obsText)), 'application/json; charset=utf-8']
  ];
  const previous = [];
  for (const [file] of entries) {
    const old = await cache.match(file);
    previous.push([file, old ? await old.arrayBuffer() : null, old?.headers.get('content-type') || 'application/octet-stream']);
  }
  try {
    for (const [file, buf, type] of entries) await cache.put(file, new Response(buf, { status: 200, headers: { 'content-type': type } }));
  } catch (error) {
    // A write failed partway: put every earlier copy back so no mixed set is left to load.
    try {
      for (const [file, buf, type] of previous) {
        if (buf === null) await cache.delete(file);
        else await cache.put(file, new Response(buf, { status: 200, headers: { 'content-type': type } }));
      }
    } catch {
      // If even the restore fails, drop this saved shell so the mixed set cannot be loaded.
      try { await caches.delete(shellName); } catch { /* Nothing more can be done here. */ }
    }
    throw error;
  }
}

// Every app file carries the shell version it belongs to. Before any app file is imported, the boot
// script reads each one and checks that version. Files from different versions never run together.
const VAULT_FILE_VERSION_MARK = 'vault-app-file-version:';
const VERSIONED_APP_FILES = [
  '/app/app.js', '/app/backup.js', '/app/catalogue-search.mjs', '/app/collection-store.js', '/app/compare.js',
  '/app/crypto.mjs', '/app/discovery.js', '/app/erase.js', '/app/insights.js', '/app/install.js',
  '/app/milestones.js', '/app/portfolio.mjs', '/app/price-search.mjs', '/app/prices.mjs', '/app/split-search.mjs',
  '/app/values.mjs', '/app/vault-backup-token.js', '/app/vault-exclusive.js', '/app/vault-organize.mjs',
  '/app/vault-security-gate.js', '/app/wishlist-view.js', '/app/wishlist.mjs', '/app/wrist.js',
  '/watch-search/collection-store.js', '/assets/js/vault-photos.js', '/assets/js/vault-store.js', '/assets/js/vault-wear-log.js'
];
function ownShellVersion() {
  try { return document?.documentElement?.getAttribute?.('data-vault-shell') || null; } catch { return null; }
}
// watch-search/collection-store.js is shared with Find a Watch and must not carry a Vault version marker.
// Its bytes are checked against the SHA-256 pinned here for this shell version. The service worker pins the same bytes.
const HASH_CHECKED_APP_FILES = {
  '/watch-search/collection-store.js': 'e1336411586b0acd1f19ef3f13257e2eab29f394c86427f4896e278c41aba208'
};
async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function appFilesMatchOwnVersion() {
  const own = ownShellVersion();
  if (!own) return true; // Not the Vault page shell.
  if (typeof fetch !== 'function') return false;
  const wanted = '// ' + VAULT_FILE_VERSION_MARK + own;
  const results = await Promise.all(VERSIONED_APP_FILES.map(async file => {
    try {
      const res = await fetch(file, { credentials: 'same-origin' });
      // A file that cannot be read stops startup here, before any app file runs, and uses the one retry.
      if (!res.ok) return 'unreadable';
      if (Object.prototype.hasOwnProperty.call(HASH_CHECKED_APP_FILES, file)) {
        return (await sha256Hex(await res.arrayBuffer())) === HASH_CHECKED_APP_FILES[file];
      }
      const text = await res.text();
      const found = text.split('\n').slice(0, 3).map(line => line.trim()).find(line => line.startsWith('// ' + VAULT_FILE_VERSION_MARK));
      return found === wanted;
    } catch { return 'unreadable'; }
  }));
  if (results.some(r => r === false)) return 'mismatch';
  if (results.some(r => r === 'unreadable')) return 'unreadable';
  return 'match';
}
async function refuseMixedAppFiles() {
  blockBootWrites();
  globalThis.__vaultAppBootFailed = true;
  if (tryAutoReloadOnce()) {
    // The one refresh of the saved copies is under way. If the reload never happens, show the error.
    setTimeout(() => showBootFailure(), 15000);
    return;
  }
  showBootFailure();
}

function tryAutoReloadOnce() {
  let seen = false;
  try { if (sessionStorage.getItem(BOOT_RETRY_KEY) === '1') seen = true; } catch { /* Fallback to window.name. */ }
  try { if (typeof globalThis.name === 'string' && globalThis.name.includes(BOOT_RETRY_MARK)) seen = true; } catch { /* Ignore. */ }
  if (seen) return false;
  let stored = false;
  try { sessionStorage.setItem(BOOT_RETRY_KEY, '1'); if (sessionStorage.getItem(BOOT_RETRY_KEY) === '1') stored = true; } catch { /* Fallback. */ }
  try {
    const prev = typeof globalThis.name === 'string' ? globalThis.name : '';
    globalThis.name = prev ? prev + ' ' + BOOT_RETRY_MARK : BOOT_RETRY_MARK;
    if (typeof globalThis.name === 'string' && globalThis.name.includes(BOOT_RETRY_MARK)) stored = true;
  } catch { /* Ignore. */ }
  if (!stored) return false;
  const go = () => { try { location.reload(); } catch { /* Ignore. */ } };
  try {
    if (globalThis.caches?.keys) {
      refreshShellFromNetwork().catch(() => {}).finally(go);
      return true;
    }
  } catch { /* Proceed to reload. */ }
  go();
  return true;
}

function bootVaultApp() {
if (hasExistingVaultState()) {
  // Fail closed before app.js and lock setup: a sealed Vault is write blocked immediately.
  try {
    if (SEALED_KEYS.some(k => localStorage.getItem(k) !== null)) blockBootWrites();
  } catch { blockBootWrites(); }
  globalThis.__vaultAppBooted = false;
  let bootTimer = bootTopTimer !== null ? bootTopTimer : (bootBlockedAtTop ? null : setTimeout(() => { bootTimer = null; showBootFailure(); }, 10000));
  bootTopTimer = null;
  vaultReady.then(() => import('./app.js')).then(() => {
    if (bootTimer !== null) { clearTimeout(bootTimer); bootTimer = null; }
    globalThis.__vaultAppBooted = true;
    // One owner model: the boot block stays until the store reports unlocked or plain.
    // Every app file was version checked, so the gate and store are this same version.
    import('./vault-security-gate.js').then(g => {
      const sync = () => {
        const unlocked = !g.isLocked() && (globalThis.__vaultSecurityReady === true || !sealedCopyPresent());
        if (unlocked) {
          removeBootWriteGuard();
          if (bootTopTimer !== null) { clearTimeout(bootTopTimer); bootTopTimer = null; }
          hideBootFailure();
        } else blockBootWrites();
      };
      if (typeof g.subscribe === 'function') g.subscribe(sync);
      sync();
    }).catch(() => { blockBootWrites(); showBootFailure(); });
    if (globalThis.__vaultSecurityReady || !getWriteGuard().active()) { clearBootRetry(); hideBootFailure(true); }
    document.removeEventListener('click', captureBootTab, true);
    if (pendingTab) document.querySelector(`nav.tab-bar button[data-open="${pendingTab}"], [data-open="${pendingTab}"]`)?.click();
  }).catch(() => {
    if (bootTimer !== null) { clearTimeout(bootTimer); bootTimer = null; }
    if (!tryAutoReloadOnce()) {
      // app.js failed and the one automatic reload is already used. Remember that, so the
      // security gate does not remove this error screen when it finishes afterwards.
      globalThis.__vaultAppBootFailed = true;
      showBootFailure();
    }
  });
} else {
  releaseBootBlockIfPlain();
  document.removeEventListener('click', captureBootTab, true);
  const byId = id => document.getElementById(id);
  const make = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const caption = value => String(value ?? '').replace(/\s+[-–—]+\s+/g, ' · ');
  const nonAscii = /[^\x00-\x7f]/;
  const referenceKey = value => {
    const s = String(value ?? '');
    const low = nonAscii.test(s) ? s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase() : s.toLowerCase();
    return nonAscii.test(low) ? low.replace(/[^\p{L}\p{N}]/gu, '') : low.replace(/[^a-z0-9]/g, '');
  };
  const readPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch { return {}; } };
  const savePref = (k, v) => { try { const p = readPrefs(); p[k] = v; localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch {} };

  const ac = new AbortController();
  const { signal } = ac;
  const tabs = ['home', 'collection', 'add', 'wishlist', 'more'];
  let tab = 'home';
  let onboardingStep = 0;
  let onboarded = Boolean(readPrefs().onboarded);
  let routerJsonPromise, routerPrefixCache, splitPromise, splitInst, splitNicknames, splitView;
  const shardJsonCache = new Map();
  let searchSeq = 0;
  let fullAppPromise = null;
  let swRegistered = false;
  let coldSearchActive = false;

  const bootState = {
    abort() { ac.abort(); },
    get tab() { return tab; },
    get splitSearch() { return splitInst; },
    get splitView() { return splitView; },
    get nicknamesPromise() { return splitNicknames; },
    get swRegistered() { return swRegistered; }
  };
  window.__vaultBoot = bootState;

  function loadFullApp(action) {
    fullAppPromise ??= import('./app.js');
    if (action) fullAppPromise.then(() => action()).catch(() => {});
    return fullAppPromise;
  }

  // The full app re-runs the cold search after handoff and rebuilds the result rows, so a replayed
  // Add or preview click waits until the replacement row is on screen.
  function replayResultClick(recordId, selector) {
    const deadline = Date.now() + 8000;
    const attempt = () => {
      const target = byId('results')?.querySelector('[data-record="' + recordId + '"] ' + selector);
      if (target) { target.click(); return; }
      if (Date.now() < deadline) setTimeout(attempt, 40);
    };
    attempt();
  }

  function nicknamesPromise() {
    splitNicknames ??= fetch('/watch-search/lookup/nicknames.json', { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : []).then(d => Array.isArray(d) ? d : []).catch(() => []);
    return splitNicknames;
  }

  function fetchRouterJson() {
    routerJsonPromise ??= fetch('/watch-search/data/search-router.json', { credentials: 'same-origin' })
      .then(r => r.ok ? r.json() : null).catch(() => null);
    return routerJsonPromise;
  }

  function getPrefixRouter(data) {
    if (routerPrefixCache) return routerPrefixCache;
    if (!data || data.format !== 'mrtictoctalk.catalogue-search-router' || data.version !== 1 || !Array.isArray(data.brands)) return null;
    const map = new Map();
    const s = String(data.prefixes ?? '');
    let pos = 0;
    const len = s.length;
    while (pos < len) {
      let comma = s.indexOf(',', pos);
      if (comma === -1) comma = len;
      if (comma > pos) {
        const colon = s.indexOf(':', pos);
        const list = [];
        let val = 0, has = false;
        for (let i = colon + 1; i < comma; i++) {
          const c = s.charCodeAt(i);
          if (c === 46) { list.push(val); val = 0; has = false; }
          else { val = val * 36 + (c <= 57 ? c - 48 : c >= 97 ? c - 87 : c - 55); has = true; }
        }
        if (has) list.push(val);
        map.set(s.slice(pos, colon), list);
      }
      pos = comma + 1;
    }
    routerPrefixCache = { L: data.prefix_length, brands: data.brands, map };
    return routerPrefixCache;
  }

  function decodeFrontList(list) {
    const out = new Array(list.length);
    let prev = '';
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      const c0 = item.charCodeAt(0);
      prev = prev.slice(0, c0 <= 57 ? c0 - 48 : c0 >= 97 ? c0 - 87 : c0 - 55) + item.slice(1);
      out[i] = prev;
    }
    return out;
  }

  function readCol(col, idx) {
    if (!col) return '';
    if (Array.isArray(col)) return col[idx] ?? '';
    if (col.d && col.i) return col.d[col.i[idx]] ?? '';
    return '';
  }
  const slugifyRef = ref => String(ref ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  async function tryFastRefSearch(text) {
    // Fast path for single-token reference queries containing digits (e.g. 126610LN, SBGM221, 310.30.42.50.01.001, 15500ST, 126600).
    if (/\s/.test(text) || !/\d/.test(text)) return null;
    const key = referenceKey(text);
    if (key.length < 5) return null;
    const data = await fetchRouterJson();
    const router = getPrefixRouter(data);
    if (!router || key.length < router.L) return null;
    const brandIds = router.map.get(key.slice(0, router.L));
    if (!brandIds || !brandIds.length || brandIds.length > 6) return null;
    const payloads = await Promise.all(brandIds.map(b => {
      const brand = router.brands[b];
      if (!brand || !/^search-shards\/[a-z0-9-]+\.json$/.test(brand.shard)) return null;
      if (!shardJsonCache.has(b)) {
        shardJsonCache.set(b, fetch('/watch-search/data/' + brand.shard, { credentials: 'omit' })
          .then(r => r.ok ? r.json() : null).catch(() => null));
      }
      return shardJsonCache.get(b);
    }));
    const exact = [];
    const prefix = [];
    for (let p = 0; p < payloads.length; p++) {
      const shard = payloads[p];
      const brand = router.brands[brandIds[p]];
      if (!shard || shard.format !== 'mrtictoctalk.catalogue-search-shard' || shard.version !== 1 || !shard.columns) return null;
      const cols = shard.columns;
      const refs = cols.reference?.q ? decodeFrontList(cols.reference.q) : cols.reference;
      const ids = cols.id?.q ? decodeFrontList(cols.id.q) : cols.id;
      const useIdRule = typeof shard.id_rule === 'string';
      const n = shard.count;
      for (let i = 0; i < n; i++) {
        const ref = String(readCol(refs, i) ?? '');
        const rk = referenceKey(ref);
        const isExact = rk === key;
        const isPrefix = !isExact && rk.startsWith(key);
        if (!isExact && !isPrefix) continue;
        const rawId = readCol(ids, i);
        const suffix = rawId === 0 || rawId === '0' || rawId === '' || rawId == null ? slugifyRef(ref) : String(rawId);
        const id = useIdRule ? brand.slug + '-' + suffix : String(rawId);
        const model = readCol(cols.model, i);
        const rec = {
          id,
          maker: brand.name,
          model,
          reference: ref,
          product_code: ref,
          collection: readCol(cols.collection, i) || model || '',
          dial: readCol(cols.dial, i),
          bezel: readCol(cols.bezel, i),
          metal: readCol(cols.metal, i),
          bracelet: readCol(cols.bracelet, i),
          case_size_mm: readCol(cols.case_size_mm, i),
          compact: true
        };
        if (isExact) exact.push(rec);
        else prefix.push(rec);
      }
    }
    const watches = exact.length ? exact : prefix;
    if (!watches.length) return null;
    return { watches };
  }

  function getSplit() {
    splitPromise ??= import('./split-search.mjs').then(mod => {
      splitInst = mod.createSplitSearch({ nicknamesPromise: nicknamesPromise() });
      return splitInst;
    }).catch(() => { splitPromise = undefined; return null; });
    return splitPromise;
  }

  function preloadRouter() {
    fetchRouterJson();
    nicknamesPromise();
  }

  const onboardingCards = [
    'Track what your watches are worth',
    'Add a watch in seconds from 17,500+ watches',
    'Private: saved on your phone, no account'
  ];
  const onboardingCopy = [
    'Find your first watch and tap Add to save it as Owned or add it to your Wishlist.',
    'Filter by brand, metal, dial or size. Each unique watch you own counts once.',
    'Export a backup from More before changing phones.'
  ];
  function renderOnboarding() {
    const root = byId('onboarding');
    root.hidden = onboarded;
    byId('home').classList.toggle('welcome', !root.hidden);
    byId('home').classList.toggle('no-watches', true);
    if (root.hidden) return;
    byId('tour-copy').textContent = onboardingCopy[onboardingStep];
    const last = onboardingStep === onboardingCards.length - 1;
    byId('onboarding-title').textContent = onboardingCards[onboardingStep];
    byId('onboarding-step').textContent = (onboardingStep + 1) + ' of ' + onboardingCards.length;
    byId('onboarding-next').hidden = last;
    byId('onboarding-add').hidden = false;
  }

  function showTab(next, focus = true) {
    tab = next;
    for (const name of tabs) {
      byId(name).hidden = name !== next;
      const btn = document.querySelector('.tab-bar [data-open="' + name + '"]');
      if (btn) {
        if (name === next) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      }
    }
    byId('pushed').hidden = true;
    if (next === 'add') preloadRouter();
    window.scrollTo(0, 0);
    if (focus) {
      if (next === 'add') byId('query').focus();
      else byId(next + '-title')?.focus();
    }
  }

  byId('count').textContent = '0 watches';
  byId('total').textContent = 'No value yet';
  byId('offline').hidden = navigator.onLine;
  document.body.classList.toggle('is-offline', !navigator.onLine);
  renderOnboarding();
  history.replaceState({ vaultTab: 'home', vaultIndex: 0 }, '');
  showTab('home', false);
  setTimeout(preloadRouter, 20);

  for (const btn of document.querySelectorAll('.tab-bar [data-open]')) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.open;
      showTab(target);
      if (target !== 'home' && target !== 'add') loadFullApp();
    }, { signal });
  }

  byId('onboarding-next')?.addEventListener('click', () => { onboardingStep++; renderOnboarding(); }, { signal });
  byId('onboarding-skip')?.addEventListener('click', () => { onboarded = true; savePref('onboarded', true); renderOnboarding(); byId('home-title')?.focus(); }, { signal });
  byId('onboarding-add')?.addEventListener('click', () => { onboarded = true; savePref('onboarded', true); renderOnboarding(); showTab('add'); }, { signal });
  byId('start-add')?.addEventListener('click', () => showTab('add'), { signal });
  byId('manual')?.addEventListener('click', () => loadFullApp(() => byId('manual')?.click()), { signal });

  const query = byId('query');
  query.addEventListener('focus', () => preloadRouter(), { signal });

  function renderSplitResults(match, text) {
    const list = byId('results');
    const watches = match?.watches ?? [];
    const statusEl = byId('search-status');
    statusEl.textContent = watches.length === 1 ? '1 match' : watches.length ? watches.length + ' matches' : 'No watches matched "' + text + '".';
    const page = watches.slice(0, 12);
    const rows = page.map(record => {
      const row = make('li', undefined, 'card search-card');
      const name = caption([record.maker, record.model].filter(Boolean).join(' ')) || 'Unidentified watch';
      const pick = make('button', '', 'tile-main');
      pick.type = 'button';
      pick.addEventListener('click', () => loadFullApp(() => {
        replayResultClick(record.id, '.tile-main');
      }), { signal });
      const copy = make('span', undefined, 'tile-copy');
      copy.append(make('strong', name), make('span', caption(record.reference), 'reference'));
      const details = [record.case_size_mm && record.case_size_mm + ' mm', record.dial, record.metal, record.bracelet?.split(',')[0]].filter(Boolean).map(caption).join(' · ');
      if (details) copy.append(make('span', details, 'reference'));
      if (referenceKey(record.product_code) !== referenceKey(record.reference)) {
        copy.append(make('span', caption(record.product_code), 'reference'));
      }
      const photoSlot = make('figure', undefined, 'watch-photo');
      const photoImg = make('img');
      photoImg.width = photoImg.height = 160;
      photoImg.loading = 'lazy';
      photoImg.decoding = 'async';
      photoImg.alt = '';
      photoSlot.append(photoImg);
      pick.append(photoSlot, copy);
      const quick = make('button', 'Add', 'quick-add');
      quick.type = 'button';
      quick.dataset.variant = record.id;
      quick.dataset.name = name + ' ' + record.product_code;
      quick.addEventListener('click', () => loadFullApp(() => {
        replayResultClick(record.id, '.quick-add');
      }), { signal });
      row.dataset.record = record.id;
      const owned = make('span', 'Owned', 'owned-badge');
      owned.hidden = true;
      copy.append(owned);
      row.append(pick, quick);
      return row;
    });
    list.replaceChildren(...rows);
    byId('more-results').hidden = watches.length <= page.length;
  }

  query.addEventListener('input', async () => {
    const seq = ++searchSeq;
    const text = query.value.trim();
    byId('results').replaceChildren();
    byId('more-results').hidden = true;
    byId('search-status').textContent = '';
    if (!text) return;
    if (text.length === 1) {
      preloadRouter();
      setTimeout(() => { if (seq === searchSeq && query.value.trim().length === 1) loadFullApp(); }, 1500);
      return;
    }
    coldSearchActive = true;
    // Try ultra-fast reference path first (0 extra JS modules!)
    const fast = await tryFastRefSearch(text);
    if (seq !== searchSeq || signal.aborted) return;
    if (fast) {
      renderSplitResults(fast, text);
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
        coldSearchActive = false;
        if (!signal.aborted) loadFullApp();
      }, 300)));
      return;
    }
    // Brand/model/nickname/fuzzy query: delegate to ./split-search.mjs
    const split = await getSplit();
    const nicknamesPending = split ? !split.nicknamesSettled() : false;
    const answer = split ? await split.search(text).catch(() => ({ fallback: 'error' })) : null;
    if (seq !== searchSeq || signal.aborted) return;
    if (!answer || answer.fallback) {
      coldSearchActive = false;
      setTimeout(() => { if (seq === searchSeq && !signal.aborted && query.value.trim()) loadFullApp(); }, 1500);
      return;
    }
    splitView = answer.view;
    renderSplitResults(answer.match, text);
    if (nicknamesPending) {
      nicknamesPromise().then(list => {
        if (!Array.isArray(list) || !list.length || seq !== searchSeq || signal.aborted) return;
        if (query.value.trim()) query.dispatchEvent(new Event('input'));
      }).catch(() => {});
    }
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => {
      coldSearchActive = false;
      if (!signal.aborted) loadFullApp();
    }, 300)));
  }, { signal });

  window.addEventListener('storage', () => loadFullApp(), { signal });

  const registerSwIdle = () => {
    const run = () => {
      if (signal.aborted || coldSearchActive || tab === 'add') return;
      if (!navigator.serviceWorker) return;
      swRegistered = true;
      import('./install.js').then(m => m.setupWorker({
        notice: byId('update'), reload: byId('reload'),
        status: () => {},
        editing: () => false
      })).catch(() => { swRegistered = false; });
    };
    if (navigator.serviceWorker?.controller) { run(); return; }
    const afterLoad = () => setTimeout(run, 350);
    if (document.readyState === 'complete') afterLoad();
    else window.addEventListener('load', afterLoad, { once: true, signal });
  };
  registerSwIdle();
}
}

// If a prior Erase All was interrupted after clearing browser storage (for example before wiping photos),
// remove only the orphaned photo databases, under the exclusive Vault lock and only while no Vault data
// exists, before booting the Vault UI. With no pending marker, boot runs synchronously as before.
async function startVaultBoot() {
  let matches = 'match';
  try { matches = await appFilesMatchOwnVersion(); } catch { matches = 'unreadable'; }
  // A mismatch, or a file whose version could not be read, fails closed the same way: writes stay
  // blocked, no data is deleted, the saved copies refresh once, and otherwise the error screen shows.
  if (matches === 'mismatch' || matches === 'unreadable') { await refuseMixedAppFiles(); return; }
  startVaultCoordination();
  if (eraseMarkerPresent()) {
    vaultReady
      .then(() => import('./erase.js'))
      .then(m => m.resumeInterruptedErase())
      .catch(() => {})
      .then(() => { try { bootVaultApp(); } catch (error) { console.warn('Vault boot failed:', error?.message ?? error); } });
  } else {
    bootVaultApp();
  }
}
startVaultBoot();
