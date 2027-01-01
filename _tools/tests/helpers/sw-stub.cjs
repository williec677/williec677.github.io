'use strict';

// Shared service-worker stub for Node tests that call runExclusive().
// Only tests that exercise exclusive Vault actions should require this helper.
function installSwStub() {
  if (typeof navigator === 'undefined') return () => {};
  const hadOwn = Object.prototype.hasOwnProperty.call(navigator, 'serviceWorker');
  const prevDesc = hadOwn ? Object.getOwnPropertyDescriptor(navigator, 'serviceWorker') : null;
  if (!navigator.serviceWorker) {
    const worker = {
      postMessage(message, ports) {
        if (message?.type === 'vault-open-windows') {
          ports?.[0]?.postMessage({ paths: [globalThis.location?.pathname || '/app/'] });
        }
      }
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: { controller: worker, getRegistration: async () => ({ active: worker }) }
    });
  }
  return () => {
    if (prevDesc) Object.defineProperty(navigator, 'serviceWorker', prevDesc);
    else if (!hadOwn) delete navigator.serviceWorker;
  };
}

module.exports = { installSwStub };
