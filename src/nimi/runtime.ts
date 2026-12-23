import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
  type NimiShellSlotState,
} from '@nimiplatform/app-shell';

export const SLOT_ENERGY_OPTIMIZER = 'energy_optimizer';
export const EVCC_AI_MAX_TOKENS = 1800;

export {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  requireNimiRuntime,
  waitForNimiShell,
};
export type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiRequireRuntimeOptions,
  NimiRequireRuntimeResult,
  NimiShellElement,
  NimiShellSlotState,
};

export type RequireRuntimeFn = (
  options?: NimiRequireRuntimeOptions,
) => Promise<NimiRequireRuntimeResult>;

let requireRuntimeOverride: RequireRuntimeFn | null = null;
const activeCancelHandlers = new Set<() => void>();
let accountEpoch = 0;

export function getAccountEpoch(): number {
  return accountEpoch;
}

export function advanceAccountEpoch(): number {
  accountEpoch += 1;
  return accountEpoch;
}

export function setRequireRuntimeOverride(fn: RequireRuntimeFn | null): void {
  requireRuntimeOverride = fn;
}

export function getRequireRuntimeFn(explicit?: RequireRuntimeFn): RequireRuntimeFn {
  return explicit ?? requireRuntimeOverride ?? requireNimiRuntime;
}

export function registerActiveNimiOperation(cancel: () => void): () => void {
  activeCancelHandlers.add(cancel);
  return () => {
    activeCancelHandlers.delete(cancel);
  };
}

export function abortAllActiveNimiOperations(): number {
  const handlers = [...activeCancelHandlers];
  activeCancelHandlers.clear();
  for (const cancel of handlers) {
    try {
      cancel();
    } catch {
      // Best-effort abort.
    }
  }
  return handlers.length;
}

export interface PassiveLifecycleCallbacks {
  readonly onAbortInFlightWork?: () => void;
  readonly onTransientDisconnect?: () => void;
  readonly onAccountSessionCleared?: (reason: 'revoked' | 'signed-out' | 'account-switch') => void;
  readonly onRevoked?: (reasonCode?: string) => void;
  readonly onViewKeyChange?: (viewKey: string | null) => void;
  readonly shell?: NimiShellElement | null;
}

export interface PassiveLifecycleController {
  readonly isRevocationLatched: () => boolean;
  readonly getCurrentViewKey: () => string | null;
  readonly getEpoch: () => number;
  readonly dispose: () => void;
}

export function createPassiveNimiLifecycleController(
  callbacks: PassiveLifecycleCallbacks = {},
): PassiveLifecycleController {
  const controller = new AbortController();
  const { signal } = controller;
  let previous: NimiAppSessionSnapshot | undefined;

  const update = (snapshot: NimiAppSessionSnapshot) => {
    const { identity, revoked, view } = snapshot;
    const scope = revoked ? null : view?.scope ?? null;
    const viewKey = revoked ? null : view?.viewKey ?? null;
    const beforeScope = previous && !previous.revoked ? previous.view?.scope ?? null : null;
    const beforeKey = previous && !previous.revoked ? previous.view?.viewKey ?? null : null;

    const changedIdentity =
      previous?.identity.status === 'signed-in' &&
      identity.status === 'signed-in' &&
      previous.identity.viewKey !== identity.viewKey;

    if (
      previous &&
      previous.revoked === revoked &&
      previous.identity.status === identity.status &&
      !changedIdentity &&
      beforeScope === scope &&
      beforeKey === viewKey
    ) {
      return;
    }

    const newlyRevoked = revoked && !previous?.revoked;
    const signedOutNow =
      !revoked &&
      identity.status === 'signed-out' &&
      Boolean(previous && (previous.identity.status === 'signed-in' || previous.revoked));
    const replacedView = beforeKey !== null && viewKey !== null && beforeKey !== viewKey;
    const accountSwitched = !newlyRevoked && !signedOutNow && (changedIdentity || replacedView);

    const shouldClear = newlyRevoked || signedOutNow || accountSwitched;
    const droppedScope = beforeScope !== null && scope !== beforeScope;

    previous = snapshot;

    if (shouldClear) advanceAccountEpoch();
    if (droppedScope || shouldClear) {
      abortAllActiveNimiOperations();
      callbacks.onAbortInFlightWork?.();
    }

    if (newlyRevoked) {
      callbacks.onAccountSessionCleared?.('revoked');
      callbacks.onRevoked?.(snapshot.issue?.reasonCode);
    } else if (signedOutNow) {
      callbacks.onAccountSessionCleared?.('signed-out');
    } else if (accountSwitched) {
      callbacks.onAccountSessionCleared?.('account-switch');
    } else if (droppedScope && !scope) {
      callbacks.onTransientDisconnect?.();
    }

    if (beforeKey !== viewKey) callbacks.onViewKeyChange?.(viewKey);
  };

  const bind = (shell: NimiShellElement) => {
    if (signal.aborted) return;
    const sync = () => {
      if (shell.snapshot) update(shell.snapshot);
    };
    shell.addEventListener('nimi:ready', sync, { signal });
    shell.addEventListener('nimi:state-change', sync, { signal });
    if (shell.snapshot) sync();
  };

  const shell = callbacks.shell ?? getNimiShell();
  if (shell) bind(shell);
  else if (typeof document !== 'undefined') {
    void waitForNimiShell({ signal, timeoutMs: 8_000 }).then(bind, () => undefined);
  }

  return {
    isRevocationLatched: () => (previous ? previous.revoked : false),
    getCurrentViewKey: () =>
      previous && !previous.revoked ? previous.view?.viewKey ?? null : null,
    getEpoch: () => getAccountEpoch(),
    dispose: () => controller.abort(),
  };
}
