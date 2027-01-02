// vault-app-file-version:56
// Local helpers keep the cold startup free of the catalogue lookup and search modules.
const make = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
function button(label, action, className) {
  const control = make('button', label, className);
  control.type = 'button';
  control.addEventListener('click', action);
  return control;
}

import { PREFS, readLocal, savePreference } from './portfolio.mjs';

export function setupInstall({ banner, more, showSteps, status }) {
  const standalone = matchMedia('(display-mode: standalone)');
  const installed = () => standalone.matches || navigator.standalone === true;
  const ios = /iPad|iPhone|iPod/i.test(navigator.userAgent) ||
    /Macintosh/i.test(navigator.userAgent) && navigator.maxTouchPoints > 1;
  const samsung = /SamsungBrowser/i.test(navigator.userAgent);
  const android = /Android/i.test(navigator.userAgent);
  const steps = ios ? ['Tap Share in Safari.', 'Tap Add to Home Screen.', 'Tap Add.']
    : samsung ? ['Tap the ☰ menu.', 'Tap Add page to.', 'Tap Home screen, then Add.']
    : android ? ['Tap the ⋮ menu in the top right.', 'Tap Add to Home screen.', 'Tap Install.']
    : ['Open your browser menu.', 'Choose Install app or Add to Home screen.', 'Confirm to install.'];
  const controls = [...document.querySelectorAll('[data-install]')];
  const dismissDays = 14 * 86400000;
  let promptEvent, justInstalled = false;
  let dismissed = Number(readLocal(PREFS, {}).installDismissedAt) || 0;

  async function persist() {
    try {
      if (!(await navigator.storage?.persisted?.())) await navigator.storage?.persist?.();
    } catch { /* The browser can decline persistent storage. */ }
  }

  async function promptInstall() {
    if (installed() || justInstalled) return;
    const event = promptEvent;
    promptEvent = undefined;
    if (!event) { showSteps(steps); return; }
    try { await event.prompt(); }
    catch { showSteps(steps); }
  }

  function dismiss() {
    dismissed = Date.now();
    savePreference('installDismissedAt', dismissed);
    render();
  }

  function render() {
    const available = !installed() && !justInstalled;
    banner.hidden = !available || Date.now() - dismissed < dismissDays;
    more.hidden = !available;
    for (const root of [banner, more]) {
      root.replaceChildren();
      if (root.hidden) continue;
      const heading = make('div', undefined, 'install-heading');
      const icon = make('img');
      icon.src = '/assets/img/brand/favicon-32x32.png';
      icon.alt = '';
      icon.width = icon.height = 46;
      heading.append(icon, make('h2', 'Install Collector’s Vault'));
      const actions = make('div', undefined, 'actions');
      actions.append(button('Install app', promptInstall, 'primary'));
      if (root === banner) actions.append(button('Dismiss', dismiss, 'secondary'));
      root.append(heading, make('p', 'Add it to your home screen and open it like any app. Free, no account.'), actions);
    }
    for (const control of controls) {
      control.dataset.installAvailable = String(available);
      control.hidden = !available || Boolean(control.closest('#onboarding') && control.dataset.onboardingReady !== 'true');
    }
  }

  controls.forEach(control => control.addEventListener('click', promptInstall));
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    if (!ios && !samsung) promptEvent = event;
  });
  window.addEventListener('appinstalled', () => {
    justInstalled = true;
    promptEvent = undefined;
    render();
    status('Installed. Open Collector’s Vault from your home screen.');
    persist();
  });
  standalone.addEventListener?.('change', () => {
    render();
    if (installed()) persist();
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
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
