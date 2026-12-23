import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { NimiAppSessionSnapshot, NimiShellElement } from '@nimiplatform/app-shell';
import { App } from '../../App';
import {
  advanceAccountEpoch,
  createPassiveNimiLifecycleController,
  getAccountEpoch,
} from '../runtime';
import { streamStrategistAdvice } from '../strategist';

function createFakeShell(initial: NimiAppSessionSnapshot): {
  shell: NimiShellElement;
  emit: (next: NimiAppSessionSnapshot) => void;
} {
  const target = new EventTarget();
  let current = initial;
  const shell = {
    get snapshot() {
      return current;
    },
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
  } as unknown as NimiShellElement;
  return {
    shell,
    emit: (next) => {
      current = next;
      target.dispatchEvent(new Event('nimi:state-change'));
    },
  };
}

function makeSnapshot(overrides: Partial<NimiAppSessionSnapshot> = {}): NimiAppSessionSnapshot {
  return {
    identity: { status: 'signed-in', viewKey: 'view-evcc-a' },
    revoked: false,
    view: { viewKey: 'view-evcc-a', scope: { signal: new AbortController().signal } as never },
    ...overrides,
  } as unknown as NimiAppSessionSnapshot;
}

describe('evcc App Shell 0.28.0 lifecycle, AI advisor epoch guard, and honest disconnected startup', () => {
  it('retains state on transient disconnect (view === null) and clears + advances epoch on revocation or account switch', () => {
    const { shell, emit } = createFakeShell(makeSnapshot());
    const onTransientDisconnect = vi.fn();
    const onAccountSessionCleared = vi.fn();
    const epochBefore = getAccountEpoch();

    const controller = createPassiveNimiLifecycleController({
      shell,
      onTransientDisconnect,
      onAccountSessionCleared,
    });

    emit(makeSnapshot({ view: null, revoked: false }));
    expect(onTransientDisconnect).toHaveBeenCalledTimes(1);
    expect(onAccountSessionCleared).not.toHaveBeenCalled();
    expect(controller.isRevocationLatched()).toBe(false);
    expect(getAccountEpoch()).toBe(epochBefore);

    emit(
      makeSnapshot({
        identity: { status: 'signed-in', viewKey: 'view-evcc-b' } as never,
        view: { viewKey: 'view-evcc-b', scope: { signal: new AbortController().signal } as never },
      }),
    );
    expect(onAccountSessionCleared).toHaveBeenCalledWith('account-switch');
    expect(getAccountEpoch()).toBe(epochBefore + 1);

    emit(makeSnapshot({ revoked: true, view: null }));
    expect(onAccountSessionCleared).toHaveBeenCalledWith('revoked');
    expect(controller.isRevocationLatched()).toBe(true);
    expect(getAccountEpoch()).toBe(epochBefore + 2);
    controller.dispose();
  });

  it('guards AI Tariff & Charging Advisor async write-back with monotonic accountEpoch', async () => {
    const res = await streamStrategistAdvice({
      prompt: 'Plan cheapest charging window',
      snapshot: null,
      requireRuntimeFn: async () => {
        advanceAccountEpoch();
        return {
          ok: true,
          scope: {
            signal: new AbortController().signal,
            client: { ai: { text: { streamTurn: vi.fn() } } },
          },
        } as never;
      },
    });
    expect(res.status).toBe('canceled');
  });

  it('starts in an honest disconnected state with zero fake solar telemetry or Polestar demo vehicles', async () => {
    window.evccNimiHost = {
      getConnection: vi.fn().mockResolvedValue(null),
      getReconnectHint: vi.fn().mockResolvedValue(null),
      getHardwareSafetyState: vi.fn().mockResolvedValue({ hardwareControlUnlocked: false }),
      setHardwareControlUnlocked: vi.fn(),
      testConnection: vi.fn(),
      loginAdminAndSave: vi.fn(),
      saveConnection: vi.fn(),
      disconnect: vi.fn(),
    };
    render(<App />);
    expect(await screen.findByText(/Connect to Self-Hosted evcc/i)).toBeInTheDocument();
    expect(screen.queryByText(/Polestar 2/i)).not.toBeInTheDocument();
  });
});
