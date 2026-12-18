import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NimiAppIntegrationProvider } from '@nimiplatform/sdk/app';
import { createStarterWorkspace } from '../../evcc/starterData';
import {
  dispatchEvccEnergyOperation,
  EVCC_ENERGY_INTEGRATION_ID,
  EVCC_ENERGY_OPERATIONS,
  EVCC_GET_SNAPSHOT_OP,
  EVCC_LIST_SESSIONS_OP,
  requestEvccIntegrationRuntime,
  serveEvccEnergyScope,
  type GetEnergySnapshotOutput,
  type ListEnergySessionsOutput,
} from '../energy-provider';
import { setRequireRuntimeOverride } from '../runtime';

afterEach(() => {
  setRequireRuntimeOverride(null);
});

describe('evcc cross-app integration provider (io.github.nimiplatform.evcc.energy.v1)', () => {
  it('declares NimiIntegrationProviderOperation metadata with retryPolicy none and supportsCancel false', () => {
    expect(EVCC_ENERGY_OPERATIONS).toHaveLength(2);
    for (const op of EVCC_ENERGY_OPERATIONS) {
      expect(op.retryPolicy).toBe('none');
      expect(op.supportsCancel).toBe(false);
      expect(op.effect).toBe('read');
      expect(() => JSON.parse(op.inputSchemaJson)).not.toThrow();
      expect(() => JSON.parse(op.outputSchemaJson)).not.toThrow();
    }
    expect(EVCC_ENERGY_OPERATIONS.map((o) => o.name)).toEqual([
      EVCC_GET_SNAPSHOT_OP,
      EVCC_LIST_SESSIONS_OP,
    ]);
  });

  it('dispatches energy.get_snapshot and energy.list_sessions with filtering and validation', () => {
    const ws = createStarterWorkspace();
    const snapshot = dispatchEvccEnergyOperation(
      () => ws,
      EVCC_GET_SNAPSHOT_OP,
      '{}',
      '2026-04-18T12:30:00Z',
    ) as GetEnergySnapshotOutput;

    expect(snapshot.asOf).toBe('2026-04-18T12:30:00Z');
    expect(snapshot.pvProductionKw).toBeGreaterThan(5);
    expect(snapshot.loadpoints).toHaveLength(2);

    const filtered = dispatchEvccEnergyOperation(
      () => ws,
      EVCC_LIST_SESSIONS_OP,
      JSON.stringify({ vehicleName: 'Polestar', mode: 'pv', limit: 2 }),
      '2026-04-18T12:30:00Z',
    ) as ListEnergySessionsOutput;

    expect(filtered.returnedCount).toBe(2);
    expect(filtered.sessions.every((s) => s.vehicleName.includes('Polestar'))).toBe(true);
    expect(filtered.sessions.every((s) => s.mode === 'pv')).toBe(true);

    expect(() =>
      dispatchEvccEnergyOperation(() => ws, EVCC_LIST_SESSIONS_OP, '{bad'),
    ).toThrow('EVCC_INVALID_INPUT');
    expect(() =>
      dispatchEvccEnergyOperation(() => ws, 'energy.unknown', '{}'),
    ).toThrow('EVCC_UNSUPPORTED_OPERATION');
  });

  it('registers, polls, completes calls, and unregisters cleanly over direct scope.client.integration', async () => {
    const ws = createStarterWorkspace();
    const controller = new AbortController();
    let pollCount = 0;

    const completed: { callId: string; resultJson: string; errorCode: string }[] = [];
    const registerProvider = vi.fn(async () => ({
      targetRef: 'target-evcc-1',
      integrationId: EVCC_ENERGY_INTEGRATION_ID,
      displayName: 'evcc · Home Energy & EV Charging',
      available: true,
      operations: [],
      permittedOperations: [],
      kind: 'app',
      ownerAppId: 'io.github.nimiplatform.evcc',
      skill: '',
      status: 'active',
    }));
    const pollProvider = vi.fn(async () => {
      pollCount += 1;
      if (pollCount === 1) {
        return {
          calls: [
            {
              callId: 'call-1',
              targetRef: 'target-evcc-1',
              operation: EVCC_GET_SNAPSHOT_OP,
              inputJson: '{}',
              consumerRef: 'consumer-1',
            },
          ],
          canceledCallIds: [],
        };
      }
      controller.abort();
      return { calls: [], canceledCallIds: [] };
    });
    const completeProvider = vi.fn(async (input) => {
      completed.push(input);
      return { ok: true };
    });
    const unregisterProvider = vi.fn(async () => ({ ok: true }));

    const mockProvider = {
      registerProvider,
      pollProvider,
      completeProvider,
      unregisterProvider,
    } as unknown as NimiAppIntegrationProvider;

    await serveEvccEnergyScope(mockProvider, () => ws, controller.signal, {
      nowIso: () => '2026-04-18T12:30:00Z',
    });

    expect(registerProvider).toHaveBeenCalledTimes(1);
    expect(completed).toHaveLength(1);
    expect(completed[0]!.errorCode).toBe('');
    const result = JSON.parse(completed[0]!.resultJson) as GetEnergySnapshotOutput;
    expect(result.loadpoints[0]!.vehicleName).toBe('Polestar 2 Long Range');
    expect(unregisterProvider).toHaveBeenCalledWith({ targetRef: 'target-evcc-1' });
  });

  it('omits action when invoking requireNimiRuntime for explicit integration calls', async () => {
    const spy = vi.fn(async () => ({
      ok: false as const,
      reason: 'disconnected' as const,
      reasonCode: 'NIMI_CONNECTION_REQUIRED' as const,
      prompted: true,
    }));
    setRequireRuntimeOverride(spy as never);

    await requestEvccIntegrationRuntime();
    expect(spy).toHaveBeenCalledTimes(1);
    const arg = (spy.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(arg.feature).toBe('evcc Home Energy Integration');
    expect('action' in arg).toBe(false);
  });
});
