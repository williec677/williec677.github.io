import { button, make } from '../watch-search/collection-actions.js';

const PREFS = 'mrtictoctalk:app-prefs:v1';

export function setupInstall({ banner, more }) {
  const standalone = matchMedia('(display-mode: standalone)');
  const installed = () => standalone.matches || navigator.standalone === true;
  const ios = /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    /Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
  let promptEvent;
  let dismissed = false;
  let justInstalled = false;
  try { dismissed = JSON.parse(localStorage.getItem(PREFS))?.installDismissed === true; }
  catch { /* Installation works when preferences are unavailable. */ }

  async function persist() {
    try {
      if (!(await navigator.storage?.persisted?.())) await navigator.storage?.persist?.();
    } catch { /* The browser can decline persistent storage. */ }
  }

  async function promptInstall() {
    const event = promptEvent;
    promptEvent = undefined;
    render();
    try { await event.prompt(); } catch { /* The event may have expired. */ }
  }

  function dismiss() {
    dismissed = true;
    try { localStorage.setItem(PREFS, JSON.stringify({ installDismissed: true })); }
    catch { /* Hide the banner for this session. */ }
    render();
  }

  function render() {
    const available = !installed() && !justInstalled && (promptEvent || ios);
    banner.hidden = !available || dismissed;
    more.hidden = !available;
    for (const root of [banner, more]) {
      root.replaceChildren();
      if (root.hidden) continue;
      if (ios && !promptEvent) root.append(make('p', 'Tap Share, then Add to Home Screen.'));
      const actions = make('div', undefined, 'actions');
      if (promptEvent) actions.append(button('Install the Vault app', promptInstall, 'primary'));
      if (root === banner) actions.append(button('Dismiss', dismiss, 'secondary'));
      if (actions.childElementCount) root.append(actions);
    }
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    promptEvent = event;
    render();
  });
  window.addEventListener('appinstalled', () => {
    justInstalled = true;
    promptEvent = undefined;
    render();
    persist();
  });
  standalone.addEventListener('change', () => {
    render();
    if (installed()) persist();
  });
  if (installed()) persist();
  render();
}

export async function setupWorker({ notice, reload, editing, status }) {
  if (!navigator.serviceWorker) return;
  try {
    const registration = await navigator.serviceWorker.register('/app/sw.js', { scope: '/app/' });
    let requested = false;
    let activated = false;
    const showWaiting = () => {
      if (registration.waiting && navigator.serviceWorker.controller) notice.hidden = false;
    };
    showWaiting();
    const watchInstall = () => registration.installing?.addEventListener('statechange', showWaiting);
    watchInstall();
    registration.addEventListener('updatefound', watchInstall);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!requested) return;
      activated = true;
      if (!editing()) location.reload();
      else reload.disabled = false;
    });
    reload.addEventListener('click', () => {
      if (editing()) {
        status('Finish editing before reloading.');
        return;
      }
      if (activated) location.reload();
      else if (registration.waiting) {
        requested = true;
        reload.disabled = true;
        registration.waiting.postMessage('activate-vault-update');
      }
    });
  } catch { /* The online app remains usable if the worker cannot register. */ }
}
