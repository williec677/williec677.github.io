// vault-app-file-version:54
// One risky Vault action at a time, and only when no other Vault tab or public collection page is open.
export const VAULT_OPEN_LOCK = 'mrtictoctalk:vault-open';
export const VAULT_V55_TAB_LOCK = 'mrtictoctalk:vault-v55-tab';
export const VAULT_UNLOCKED_LOCK = 'mrtictoctalk:vault-unlocked';
export const VAULT_OPEN_IN_OTHER_TAB = 'Your Vault is open in another tab. Close it there to continue here.';
export const SPACE_CHECK_KEY = 'mrtictoctalk:vault-space-check:v1';
export const EXCLUSIVE_MARK_KEY = 'mrtictoctalk:vault-exclusive-active:v1';

const OTHER_TABS = 'Close your other Vault tabs and try again.';
const PUBLIC_PAGE = 'Close the public collection page and try again.';
const BOTH_PAGES = 'Close your other Vault tabs and the public collection page and try again.';
const NO_SW = 'Reload this page and try again. Close any other Vault tabs or public collection pages first.';
const NO_LOCKS = 'This browser cannot safely make this change. Use an up to date browser. Exports, adding and editing still work.';
const NO_SPACE = 'There is not enough browser storage to keep a recovery copy. Nothing was changed. Free up space and try again.';
const BUSY = 'Please wait for the current change to finish.';
const WAITING = 'Another tab is finishing a change. This page will open when it is done.';
const JOIN_FAILED = 'This browser could not lock Vault tabs safely. Reload this page before making major changes.';
const PLEASE_WAIT = 'Please wait.';

let releaseShared = null;
let sharedRequest = null;
let sharedHeld = false;
let v55TabHeld = false;
let v55TabLockApi = null;
let v55TabJoining = null;
let releaseUnlocked = null;
let unlockedRequest = null;
let unlockedHeld = false;
let joining = null;
let joinFailed = false;
let active = false;
let deferredLock = false;
let beforeExclusiveHook = null;

const locks = () => globalThis.navigator?.locks;

export function setBeforeExclusive(fn) {
  beforeExclusiveHook = typeof fn === 'function' ? fn : null;
}

export const joinVaultFailed = () => joinFailed;

function showNotice(text, id) {
  if (typeof document === 'undefined') return;
  let node = document.getElementById(id);
  if (!node) {
    node = document.createElement('p');
    node.id = id;
    node.setAttribute('role', 'status');
    document.body?.prepend(node);
  }
  node.textContent = text;
  node.hidden = false;
}

function hideNotice(id) {
  const node = typeof document === 'undefined' ? null : document.getElementById(id);
  if (node) node.hidden = true;
}

function holdShared() {
  return new Promise((resolve, reject) => {
    let settled = false;
    sharedRequest = locks().request(VAULT_OPEN_LOCK, { mode: 'shared' }, () => {
      sharedHeld = true;
      joinFailed = false;
      settled = true;
      resolve();
      return new Promise(release => { releaseShared = release; });
    }).catch(error => {
      sharedHeld = false;
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}


export function ensureV55TabLock() {
  const lockApi = locks();
  if (!lockApi?.request) return Promise.resolve();
  if (v55TabHeld && v55TabLockApi === lockApi) return Promise.resolve();
  v55TabHeld = false;
  v55TabLockApi = lockApi;
  v55TabJoining ??= new Promise(resolve => {
    let settled = false;
    lockApi.request(VAULT_V55_TAB_LOCK, { mode: 'shared' }, () => {
      v55TabHeld = true;
      if (!settled) { settled = true; resolve(); }
      return new Promise(() => {});
    }).catch(() => {
      v55TabHeld = false;
      if (!settled) { settled = true; resolve(); }
    });
  }).finally(() => { v55TabJoining = null; });
  return v55TabJoining;
}

async function hasOlderAppTab(timeoutMs = 800) {
  const lockApi = locks();
  let v55Count = v55TabHeld ? 1 : 0;
  let openCount = sharedHeld ? 1 : 0;
  if (typeof lockApi?.query === 'function') {
    try {
      const state = await lockApi.query();
      const held = Array.isArray(state?.held) ? state.held : [];
      v55Count = Math.max(v55Count, held.filter(item => item?.name === VAULT_V55_TAB_LOCK).length);
      openCount = Math.max(openCount, held.filter(item => item?.name === VAULT_OPEN_LOCK).length);
    } catch { /* Fall back to window check. */ }
  }
  const sw = globalThis.navigator?.serviceWorker;
  let hasActiveSw = Boolean(sw?.controller);
  if (!hasActiveSw && typeof sw?.getRegistration === 'function') {
    try {
      const reg = await raceDeadline(sw.getRegistration(), Date.now() + 250);
      hasActiveSw = Boolean(reg?.active);
    } catch { /* Ignore. */ }
  }
  // This page runs v55, so count it even when its own v55 tab lock request was rejected.
  if (!v55TabHeld) { v55Count += 1; openCount += sharedHeld ? 0 : 1; }
  if (hasActiveSw) {
    const windows = await otherWindows(timeoutMs);
    if (!windows.ok) return true;
    const allPaths = Array.isArray(windows.paths) ? windows.paths : [];
    const totalAppWindows = allPaths.filter(p => p === '/app' || p.startsWith('/app/')).length;
    return totalAppWindows > v55Count;
  }
  return openCount > v55Count;
}

export async function isVaultOpenInAnotherTab() {
  const lockApi = locks();
  if (!lockApi?.request) return false;
  if (unlockedHeld) return false;
  await ensureV55TabLock();
  if (typeof lockApi.query === 'function') {
    try {
      const state = await lockApi.query();
      const held = Array.isArray(state?.held) ? state.held : [];
      if (held.some(item => item?.name === VAULT_UNLOCKED_LOCK)) return true;
    } catch { /* Continue with older-tab check. */ }
  }
  return await hasOlderAppTab(500);
}

export async function acquireUnlockedTabLock() {
  const lockApi = locks();
  if (!lockApi?.request) return { ok: true, supported: false };
  if (unlockedHeld) return { ok: true, supported: true };
  await ensureV55TabLock();
  if (await hasOlderAppTab(800)) {
    return { ok: false, supported: true, reason: 'older-tab', message: VAULT_OPEN_IN_OTHER_TAB };
  }
  const got = await new Promise((resolve, reject) => {
    let settled = false;
    unlockedRequest = lockApi.request(VAULT_UNLOCKED_LOCK, { mode: 'exclusive', ifAvailable: true }, lock => {
      if (!lock) {
        if (!settled) { settled = true; resolve(false); }
        return undefined;
      }
      unlockedHeld = true;
      if (!settled) { settled = true; resolve(true); }
      return new Promise(release => { releaseUnlocked = release; });
    }).catch(error => {
      unlockedHeld = false;
      if (!settled) { settled = true; reject(error); }
    });
  });
  if (!got) {
    unlockedRequest = null;
    return { ok: false, supported: true, reason: 'other-unlocked-tab', message: VAULT_OPEN_IN_OTHER_TAB };
  }
  return { ok: true, supported: true };
}

export function releaseUnlockedTabLock() {
  unlockedHeld = false;
  const release = releaseUnlocked;
  releaseUnlocked = null;
  release?.();
  unlockedRequest = null;
}

export function joinVault() {
  ensureV55TabLock();
  if (!locks()?.request) return Promise.resolve();
  if (sharedHeld) return Promise.resolve();
  joining ??= (async () => {
    let shown = false;
    const timer = setTimeout(() => { shown = true; showNotice(WAITING, 'vault-exclusive-wait'); }, 40);
    try {
      await holdShared();
    } catch (error) {
      joinFailed = true;
      showNotice(JOIN_FAILED, 'vault-exclusive-wait');
      shown = false;
      throw error;
    } finally {
      clearTimeout(timer);
      if (shown) hideNotice('vault-exclusive-wait');
      joining = null;
    }
  })();
  return joining;
}

async function dropShared() {
  sharedHeld = false;
  const release = releaseShared;
  releaseShared = null;
  release?.();
  try { await sharedRequest; } catch { /* Released. */ }
  sharedRequest = null;
}

export const exclusiveActive = () => active;

export function removeLeftoverSpaceCheck() {
  try { localStorage.removeItem(SPACE_CHECK_KEY); } catch { /* Storage unavailable. */ }
  try { localStorage.removeItem(EXCLUSIVE_MARK_KEY); } catch { /* Storage unavailable. */ }
}

function storageSize() {
  let size = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      size += String(key).length + String(localStorage.getItem(key) ?? '').length;
    }
  } catch { return 0; }
  return size;
}

function checkSpace() {
  const length = Math.max(1024, storageSize() * 2);
  try {
    localStorage.setItem(SPACE_CHECK_KEY, 'x'.repeat(length));
    localStorage.removeItem(SPACE_CHECK_KEY);
    return true;
  } catch {
    try { localStorage.removeItem(SPACE_CHECK_KEY); } catch { /* Nothing stored. */ }
    return false;
  }
}

function vaultPath(pathname) {
  return pathname === '/app' || pathname.startsWith('/app/') ||
    pathname === '/watch-search' || pathname.startsWith('/watch-search/') ||
    pathname === '/collector-vault' || pathname.startsWith('/collector-vault/');
}

function publicPath(pathname) {
  return pathname === '/watch-search' || pathname.startsWith('/watch-search/') ||
    pathname === '/collector-vault' || pathname.startsWith('/collector-vault/');
}

function raceDeadline(promise, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return Promise.resolve(null);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), remaining);
    Promise.resolve(promise).then(
      value => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); resolve(null); }
    );
  });
}

async function otherWindows(timeoutMs = 2000) {
  const sw = globalThis.navigator?.serviceWorker;
  if (!sw) return { ok: false };
  const deadline = Date.now() + timeoutMs;
  let worker = sw.controller ?? null;
  while (!worker && Date.now() < deadline) {
    const reg = await raceDeadline(
      (() => { try { return sw.getRegistration(); } catch { return null; } })(),
      deadline
    );
    worker = reg?.active ?? sw.controller ?? null;
    if (!worker && sw.ready && Date.now() < deadline) {
      const ready = await raceDeadline(sw.ready, Math.min(deadline, Date.now() + 200));
      worker = ready?.active ?? sw.controller ?? null;
    }
    if (!worker && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(1, deadline - Date.now()))));
    }
  }
  if (!worker) return { ok: false };
  const remaining = deadline - Date.now();
  if (remaining <= 0) return { ok: false };
  const answer = await new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => { try { channel.port1.close(); } catch {} resolve(null); }, remaining);
    channel.port1.onmessage = event => { clearTimeout(timer); try { channel.port1.close(); } catch {} resolve(event.data); };
    try { worker.postMessage({ type: 'vault-open-windows' }, [channel.port2]); }
    catch { clearTimeout(timer); try { channel.port1.close(); } catch {} resolve(null); }
  });
  if (!answer || !Array.isArray(answer.paths)) return { ok: false };
  const here = globalThis.location?.pathname ?? '/app/';
  let seenSelf = false;
  const others = [];
  for (const pathname of answer.paths) {
    if (!vaultPath(pathname)) continue;
    if (!seenSelf && pathname === here) { seenSelf = true; continue; }
    others.push(pathname);
  }
  return { ok: true, others, paths: answer.paths };
}

function refusalFor(others, hasOtherAppTab = false) {
  const pub = others.some(publicPath);
  const app = hasOtherAppTab || others.some(path => path === '/app' || path.startsWith('/app/'));
  if (pub && app) return BOTH_PAGES;
  if (pub) return PUBLIC_PAGE;
  return OTHER_TABS;
}

function cover() {
  if (typeof document === 'undefined' || !document.documentElement) return () => {};
  const root = document.documentElement;
  const previous = root.inert;
  root.inert = true;
  showNotice(PLEASE_WAIT, 'vault-exclusive-cover');
  return () => {
    root.inert = previous;
    hideNotice('vault-exclusive-cover');
  };
}

export async function runExclusive(label, work) {
  if (!locks()?.request) throw Error(NO_LOCKS);
  if (joinFailed) throw Error(JOIN_FAILED);
  if (active) throw Error(BUSY);
  active = true;
  deferredLock = false;
  let releaseExclusive = null;
  let uncover = () => {};
  try {
    if (!sharedHeld) await joinVault();
    await dropShared();
    const got = await new Promise((resolve, reject) => {
      locks().request(VAULT_OPEN_LOCK, { mode: 'exclusive', ifAvailable: true }, lock => {
        if (!lock) { resolve(false); return undefined; }
        resolve(true);
        return new Promise(release => { releaseExclusive = release; });
      }).catch(reject);
    });
    if (!got) {
      try { await holdShared(); } catch { /* The page is closing. */ }
      const windows = await otherWindows(500);
      if (windows.ok && windows.others.some(publicPath)) throw Error(BOTH_PAGES);
      throw Error(OTHER_TABS);
    }
    const windows = await otherWindows(2000);
    if (!windows.ok) throw Error(NO_SW);
    if (windows.others.length) throw Error(refusalFor(windows.others));
    if (label !== 'recover' && label !== 'erase' && !checkSpace()) throw Error(NO_SPACE);
    uncover = cover();
    globalThis.__vaultExclusiveHold = true;
    if (beforeExclusiveHook) await beforeExclusiveHook();
    return await work();
  } finally {
    globalThis.__vaultExclusiveHold = false;
    uncover();
    releaseExclusive?.();
    releaseExclusive = null;
    if (locks()?.request && !sharedHeld) {
      try { await holdShared(); } catch { /* The page is closing. */ }
    }
    active = false;
    if (deferredLock) {
      deferredLock = false;
      try { globalThis.dispatchEvent?.(new CustomEvent('vault-exclusive-ended')); } catch { /* No window. */ }
    }
  }
}

export function noteDeferredLock() {
  if (active) deferredLock = true;
  return active;
}
