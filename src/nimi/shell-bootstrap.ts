import { registerNimiShellElements } from '@nimiplatform/app-shell/runtime';

export const EVCC_APP_ID = 'io.github.nimiplatform.evcc';

let initialized = false;

export function initNimiShellForNativeRenderer(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;

  if (
    !document.getElementById('nimi-shell-bootstrap') &&
    typeof __NIMI_APP_SHELL_BOOTSTRAP__ !== 'undefined'
  ) {
    const script = document.createElement('script');
    script.type = 'application/json';
    script.id = 'nimi-shell-bootstrap';
    script.textContent = JSON.stringify(__NIMI_APP_SHELL_BOOTSTRAP__);
    document.head.appendChild(script);
  }

  registerNimiShellElements();

  if (!document.querySelector('nimi-shell') && document.body) {
    const shell = document.createElement('nimi-shell');
    shell.setAttribute('app-id', EVCC_APP_ID);
    shell.setAttribute('access-mode', 'guest-preview');
    document.body.prepend(shell);
  }
}
