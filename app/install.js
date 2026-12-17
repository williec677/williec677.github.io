import { button, make } from '../watch-search/collection-actions.js';

const PREFS = 'mrtictoctalk:app-prefs:v1';

export function setupInstall({ banner, more }) {
  const standalone = matchMedia('(display-mode: standalone)');
  const installed = () => standalone.matches || navigator.standalone === true;
  const ios = /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    /Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
  const androidChrome = /Android/i.test(navigator.userAgent) && /Chrome\//i.test(navigator.userAgent);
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
    if (!event) return;
    promptEvent = undefined;
    try { await event.prompt(); } catch { /* The menu remains available if the event expired. */ }
    finally { render(); }
  }

  function dismiss() {
    dismissed = true;
    try { localStorage.setItem(PREFS, JSON.stringify({ installDismissed: true })); }
    catch { /* Hide the banner for this session. */ }
    render();
  }

  function render() {
    const available = !installed() && !justInstalled;
    banner.hidden = !available || dismissed || !(promptEvent || ios);
    more.hidden = !available || !(promptEvent || ios || androidChrome);
    for (const root of [banner, more]) {
      root.replaceChildren();
      if (root.hidden) continue;
      if (root === more && androidChrome && !promptEvent) {
        root.append(make('h2', 'Install the Vault app'),
          make('p', 'Open the browser menu, tap Add to Home screen or Install app, then follow the prompts.'));
      }
      if (ios && !promptEvent) root.append(make('p', 'Tap Share, then Add to Home Screen.'));
      const actions = make('div', undefined, 'actions');
      if (promptEvent) actions.append(button('Install the Vault app', promptInstall, 'primary'));
      if (root === banner) actions.append(button('Dismiss', dismiss, 'secondary'));
      if (actions.childElementCount) root.append(actions);
    }
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    if (ios) return;
    promptEvent = event;
    render();
  });
  window.addEventListener('appinstalled', () => {
    justInstalled = true;
    promptEvent = undefined;
    render();
    persist();
  });
  standalone.addEventListener?.('change', () => {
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
    let controller = navigator.serviceWorker.controller;
    const showWaiting = () => {
      if ((!registration.waiting && !activated) || !navigator.serviceWorker.controller || !notice.hidden) return;
      notice.hidden = false;
      notice.querySelector('[role="status"]').textContent = 'Update ready';
    };
    showWaiting();
    const watchInstall = () => registration.installing?.addEventListener('statechange', showWaiting);
    watchInstall();
    registration.addEventListener('updatefound', watchInstall);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      const previous = controller;
      controller = navigator.serviceWorker.controller;
      if (!previous || previous === controller) return;
      activated = true;
      reload.disabled = false;
      if (requested && !editing()) location.reload();
      else showWaiting();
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
