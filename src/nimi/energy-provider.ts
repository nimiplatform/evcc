import {
  getNimiShell,
  waitForNimiShell,
  type NimiAppScope,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type {
  NimiAppIntegrationProvider,
  NimiIntegrationProviderOperation,
} from '@nimiplatform/sdk/app';
import { summarizeChargingSessions } from '../evcc/analytics';
import { computeEnergyFlow, formatHourToClock } from '../evcc/physics';
import { loadEvccWorkspace } from '../evcc/storage';
import type { ChargeMode, CurrencyCode, EvccWorkspace } from '../evcc/types';
import { guardNimiIntegrationRuntime } from './runtime';

export const EVCC_ENERGY_INTEGRATION_ID = 'io.github.nimiplatform.evcc.energy.v1';
export const EVCC_ENERGY_DISPLAY_NAME = 'evcc · Home Energy & EV Charging';
export const EVCC_GET_SNAPSHOT_OP = 'energy.get_snapshot';
export const EVCC_LIST_SESSIONS_OP = 'energy.list_sessions';

export interface GetEnergySnapshotOutput {
  readonly asOf: string;
  readonly siteTitle: string;
  readonly currency: CurrencyCode;
  readonly simulatedClock: string;
  readonly pvProductionKw: number;
  readonly homeLoadKw: number;
  readonly evTotalKw: number;
  readonly batterySocPct: number;
  readonly batteryPowerKw: number;
  readonly gridPowerKw: number;
  readonly gridImportKw: number;
  readonly gridExportKw: number;
  readonly selfConsumptionPct: number;
  readonly evSolarSharePct: number;
  readonly currentTariffPrice: number;
  readonly loadpoints: readonly {
    readonly id: string;
    readonly title: string;
    readonly vehicleName: string;
    readonly mode: ChargeMode;
    readonly currentSocPct: number;
    readonly targetSocPct: number;
    readonly chargingPowerKw: number;
    readonly activePhases: 0 | 1 | 3;
    readonly currentAmps: number;
    readonly departureTime: string;
    readonly estimatedCompletionTime: string | null;
    readonly statusLabel: string;
  }[];
}

export interface ListEnergySessionsInput {
  readonly limit?: number;
  readonly vehicleName?: string;
  readonly mode?: ChargeMode;
}

export interface ListEnergySessionsOutput {
  readonly asOf: string;
  readonly siteTitle: string;
  readonly currency: CurrencyCode;
  readonly totalSessions: number;
  readonly returnedCount: number;
  readonly summary: {
    readonly totalEnergyKwh: number;
    readonly weightedSolarSharePct: number;
    readonly totalGridCost: number;
    readonly totalPublicSavings: number;
    readonly totalCo2AvoidedKg: number;
  };
  readonly sessions: readonly {
    readonly id: string;
    readonly startedAt: string;
    readonly endedAt: string;
    readonly loadpointTitle: string;
    readonly vehicleName: string;
    readonly mode: ChargeMode;
    readonly energyKwh: number;
    readonly solarSharePct: number;
    readonly gridPricePerKwh: number;
    readonly gridCost: number;
    readonly publicSavings: number;
    readonly co2AvoidedKg: number;
    readonly notes: string;
  }[];
}

const GET_SNAPSHOT_INPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {},
});

const GET_SNAPSHOT_OUTPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    asOf: { type: 'string' },
    siteTitle: { type: 'string' },
    currency: { type: 'string', enum: ['EUR', 'USD'] },
    simulatedClock: { type: 'string' },
    pvProductionKw: { type: 'number' },
    homeLoadKw: { type: 'number' },
    evTotalKw: { type: 'number' },
    batterySocPct: { type: 'number' },
    batteryPowerKw: { type: 'number' },
    gridPowerKw: { type: 'number' },
    gridImportKw: { type: 'number' },
    gridExportKw: { type: 'number' },
    selfConsumptionPct: { type: 'integer' },
    evSolarSharePct: { type: 'integer' },
    currentTariffPrice: { type: 'number' },
    loadpoints: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          vehicleName: { type: 'string' },
          mode: { type: 'string', enum: ['off', 'pv', 'minpv', 'now'] },
          currentSocPct: { type: 'number' },
          targetSocPct: { type: 'number' },
          chargingPowerKw: { type: 'number' },
          activePhases: { type: 'integer' },
          currentAmps: { type: 'number' },
          departureTime: { type: 'string' },
          estimatedCompletionTime: { type: ['string', 'null'] },
          statusLabel: { type: 'string' },
        },
        required: [
          'id',
          'title',
          'vehicleName',
          'mode',
          'currentSocPct',
          'targetSocPct',
          'chargingPowerKw',
          'activePhases',
          'currentAmps',
          'departureTime',
          'estimatedCompletionTime',
          'statusLabel',
        ],
      },
    },
  },
  required: [
    'asOf',
    'siteTitle',
    'currency',
    'simulatedClock',
    'pvProductionKw',
    'homeLoadKw',
    'evTotalKw',
    'batterySocPct',
    'batteryPowerKw',
    'gridPowerKw',
    'gridImportKw',
    'gridExportKw',
    'selfConsumptionPct',
    'evSolarSharePct',
    'currentTariffPrice',
    'loadpoints',
  ],
});

const LIST_SESSIONS_INPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    vehicleName: { type: 'string', maxLength: 100 },
    mode: { type: 'string', enum: ['off', 'pv', 'minpv', 'now'] },
  },
});

const LIST_SESSIONS_OUTPUT_SCHEMA = JSON.stringify({
  type: 'object',
  additionalProperties: false,
  properties: {
    asOf: { type: 'string' },
    siteTitle: { type: 'string' },
    currency: { type: 'string', enum: ['EUR', 'USD'] },
    totalSessions: { type: 'integer' },
    returnedCount: { type: 'integer' },
    summary: {
      type: 'object',
      properties: {
        totalEnergyKwh: { type: 'number' },
        weightedSolarSharePct: { type: 'integer' },
        totalGridCost: { type: 'number' },
        totalPublicSavings: { type: 'number' },
        totalCo2AvoidedKg: { type: 'number' },
      },
      required: [
        'totalEnergyKwh',
        'weightedSolarSharePct',
        'totalGridCost',
        'totalPublicSavings',
        'totalCo2AvoidedKg',
      ],
    },
    sessions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          startedAt: { type: 'string' },
          endedAt: { type: 'string' },
          loadpointTitle: { type: 'string' },
          vehicleName: { type: 'string' },
          mode: { type: 'string', enum: ['off', 'pv', 'minpv', 'now'] },
          energyKwh: { type: 'number' },
          solarSharePct: { type: 'number' },
          gridPricePerKwh: { type: 'number' },
          gridCost: { type: 'number' },
          publicSavings: { type: 'number' },
          co2AvoidedKg: { type: 'number' },
          notes: { type: 'string' },
        },
        required: [
          'id',
          'startedAt',
          'endedAt',
          'loadpointTitle',
          'vehicleName',
          'mode',
          'energyKwh',
          'solarSharePct',
          'gridPricePerKwh',
          'gridCost',
          'publicSavings',
          'co2AvoidedKg',
          'notes',
        ],
      },
    },
  },
  required: [
    'asOf',
    'siteTitle',
    'currency',
    'totalSessions',
    'returnedCount',
    'summary',
    'sessions',
  ],
});

export const EVCC_ENERGY_OPERATIONS: readonly NimiIntegrationProviderOperation[] = Object.freeze([
  {
    name: EVCC_GET_SNAPSHOT_OP,
    displayName: 'Get live home energy & EV flow snapshot',
    description:
      'Return real-time Solar PV generation, home battery SoC/power, home load, utility grid import/export, and active EV wallbox loadpoint states.',
    inputSchemaJson: GET_SNAPSHOT_INPUT_SCHEMA,
    outputSchemaJson: GET_SNAPSHOT_OUTPUT_SCHEMA,
    effect: 'read',
    supportsCancel: false,
    retryPolicy: 'none',
  },
  {
    name: EVCC_LIST_SESSIONS_OP,
    displayName: 'List EV charging sessions & CO2 savings',
    description:
      'Return logged evcc EV charging sessions with energy kWh, solar share %, grid cost, public fast-charger savings, and kg CO2 avoided.',
    inputSchemaJson: LIST_SESSIONS_INPUT_SCHEMA,
    outputSchemaJson: LIST_SESSIONS_OUTPUT_SCHEMA,
    effect: 'read',
    supportsCancel: false,
    retryPolicy: 'none',
  },
]);

export function selectEnergySnapshot(
  workspace: EvccWorkspace,
  nowIso: string = new Date().toISOString(),
): GetEnergySnapshotOutput {
  const flow = computeEnergyFlow(workspace);
  const resultById = new Map(flow.loadpoints.map((r) => [r.loadpointId, r]));

  return {
    asOf: nowIso,
    siteTitle: workspace.siteTitle,
    currency: workspace.currency,
    simulatedClock: formatHourToClock(workspace.simulator.hourOfDay),
    pvProductionKw: flow.pvProductionKw,
    homeLoadKw: flow.homeLoadKw,
    evTotalKw: flow.evTotalKw,
    batterySocPct: workspace.simulator.batterySocPct,
    batteryPowerKw: flow.batteryPowerKw,
    gridPowerKw: flow.gridPowerKw,
    gridImportKw: flow.gridImportKw,
    gridExportKw: flow.gridExportKw,
    selfConsumptionPct: flow.selfConsumptionPct,
    evSolarSharePct: flow.evSolarSharePct,
    currentTariffPrice: flow.currentTariffPrice,
    loadpoints: workspace.loadpoints.map((lp) => {
      const live = resultById.get(lp.id);
      return {
        id: lp.id,
        title: lp.title,
        vehicleName: lp.vehicleName,
        mode: lp.mode,
        currentSocPct: lp.currentSocPct,
        targetSocPct: lp.targetSocPct,
        chargingPowerKw: live?.chargingPowerKw ?? 0,
        activePhases: live?.activePhases ?? 0,
        currentAmps: live?.currentAmps ?? 0,
        departureTime: lp.departureTime,
        estimatedCompletionTime: live?.estimatedCompletionTime ?? null,
        statusLabel: live?.statusLabel ?? 'Idle',
      };
    }),
  };
}

const VALID_MODES = new Set<ChargeMode>(['off', 'pv', 'minpv', 'now']);

export function selectEnergySessions(
  workspace: EvccWorkspace,
  input: ListEnergySessionsInput = {},
  nowIso: string = new Date().toISOString(),
): ListEnergySessionsOutput {
  const limit = Math.min(50, Math.max(1, Math.round(input.limit ?? 20)));
  const vehicleNeedle = input.vehicleName?.trim().toLowerCase() ?? '';

  const filtered = workspace.sessions.filter((s) => {
    if (vehicleNeedle && !s.vehicleName.toLowerCase().includes(vehicleNeedle)) return false;
    if (input.mode && s.mode !== input.mode) return false;
    return true;
  });

  const sliced = filtered.slice(0, limit);
  const summary = summarizeChargingSessions(filtered);

  return {
    asOf: nowIso,
    siteTitle: workspace.siteTitle,
    currency: workspace.currency,
    totalSessions: filtered.length,
    returnedCount: sliced.length,
    summary: {
      totalEnergyKwh: summary.totalEnergyKwh,
      weightedSolarSharePct: summary.weightedSolarSharePct,
      totalGridCost: summary.totalGridCost,
      totalPublicSavings: summary.totalPublicSavings,
      totalCo2AvoidedKg: summary.totalCo2AvoidedKg,
    },
    sessions: sliced.map((s) => ({
      id: s.id,
      startedAt: s.startedAt,
      endedAt: s.endedAt,
      loadpointTitle: s.loadpointTitle,
      vehicleName: s.vehicleName,
      mode: s.mode,
      energyKwh: s.energyKwh,
      solarSharePct: s.solarSharePct,
      gridPricePerKwh: s.gridPricePerKwh,
      gridCost: s.gridCost,
      publicSavings: s.publicSavings,
      co2AvoidedKg: s.co2AvoidedKg,
      notes: s.notes,
    })),
  };
}

export function dispatchEvccEnergyOperation(
  readWorkspace: () => EvccWorkspace,
  operation: string,
  inputJson: string,
  nowIso: string = new Date().toISOString(),
): unknown {
  let parsed: unknown = {};
  if (inputJson && inputJson.trim()) {
    try {
      parsed = JSON.parse(inputJson) as unknown;
    } catch {
      throw new Error('EVCC_INVALID_INPUT');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('EVCC_INVALID_INPUT');
  }
  const obj = parsed as Record<string, unknown>;

  if (operation === EVCC_GET_SNAPSHOT_OP) {
    return selectEnergySnapshot(readWorkspace(), nowIso);
  }

  if (operation === EVCC_LIST_SESSIONS_OP) {
    const rawMode = typeof obj.mode === 'string' ? obj.mode.trim().toLowerCase() : undefined;
    if (rawMode !== undefined && !VALID_MODES.has(rawMode as ChargeMode)) {
      throw new Error('EVCC_INVALID_INPUT');
    }
    return selectEnergySessions(
      readWorkspace(),
      {
        limit:
          typeof obj.limit === 'number' && Number.isFinite(obj.limit) ? obj.limit : undefined,
        vehicleName: typeof obj.vehicleName === 'string' ? obj.vehicleName : undefined,
        mode: rawMode as ChargeMode | undefined,
      },
      nowIso,
    );
  }

  throw new Error('EVCC_UNSUPPORTED_OPERATION');
}

export async function serveEvccEnergyScope(
  provider: NimiAppIntegrationProvider,
  readWorkspace: () => EvccWorkspace,
  signal: AbortSignal,
  options: { readonly nowIso?: () => string } = {},
): Promise<void> {
  const target = await provider.registerProvider({
    integrationId: EVCC_ENERGY_INTEGRATION_ID,
    displayName: EVCC_ENERGY_DISPLAY_NAME,
    skill:
      'Query live home solar PV, battery SoC, grid import/export, EV wallbox loadpoints, and logged EV charging sessions with CO2 savings from evcc.',
    operations: [...EVCC_ENERGY_OPERATIONS],
  });

  try {
    while (!signal.aborted) {
      let batch;
      try {
        batch = await provider.pollProvider({ waitMs: 25_000 });
      } catch {
        if (signal.aborted) break;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        continue;
      }

      for (const call of batch.calls) {
        if (signal.aborted) return;
        let resultJson = '';
        let errorCode = '';
        try {
          if (call.targetRef !== target.targetRef) {
            throw new Error('EVCC_TARGET_MISMATCH');
          }
          const payload = dispatchEvccEnergyOperation(
            readWorkspace,
            call.operation,
            call.inputJson,
            options.nowIso?.() ?? new Date().toISOString(),
          );
          resultJson = JSON.stringify(payload);
        } catch (cause) {
          resultJson = '';
          errorCode =
            cause instanceof Error && /^EVCC_[A-Z_]+$/.test(cause.message)
              ? cause.message
              : 'EVCC_OPERATION_FAILED';
        }
        if (!signal.aborted) {
          await provider
            .completeProvider({
              callId: call.callId,
              resultJson,
              errorCode,
            })
            .catch(() => undefined);
        }
      }
    }
  } finally {
    await provider
      .unregisterProvider({ targetRef: target.targetRef })
      .catch(() => undefined);
  }
}

/**
 * Optional explicit helper when a user explicitly asks to verify or connect
 * the cross-app integration channel; omits `action` per Nimi v2 contract.
 */
export async function requestEvccIntegrationRuntime(signal?: AbortSignal) {
  return guardNimiIntegrationRuntime({
    feature: 'evcc Home Energy Integration',
    signal,
  });
}

/**
 * Passively attaches to `<nimi-shell>` and registers `io.github.nimiplatform.evcc.energy.v1`
 * over direct `scope.client.integration` whenever a connected Runtime scope is active.
 */
export function attachEvccEnergyProvider(
  options: {
    readonly shell?: NimiShellElement | null;
    readonly readWorkspace?: () => EvccWorkspace;
  } = {},
): () => void {
  const readWorkspace = options.readWorkspace ?? loadEvccWorkspace;
  let disposed = false;
  let activeController: AbortController | null = null;
  let activeScopeRef: NimiAppScope | null = null;
  let boundShell: NimiShellElement | null = null;

  const stopCurrent = (): void => {
    activeController?.abort();
    activeController = null;
    activeScopeRef = null;
  };

  const startForScope = (scope: NimiAppScope | null | undefined): void => {
    if (disposed) return;
    if (!scope || scope.signal.aborted) {
      stopCurrent();
      return;
    }
    if (activeScopeRef === scope) return;
    stopCurrent();

    const candidate = (
      scope.client as { integration?: Partial<NimiAppIntegrationProvider> }
    ).integration;
    if (
      !candidate ||
      typeof candidate.registerProvider !== 'function' ||
      typeof candidate.pollProvider !== 'function' ||
      typeof candidate.completeProvider !== 'function' ||
      typeof candidate.unregisterProvider !== 'function'
    ) {
      return;
    }
    const provider = candidate as NimiAppIntegrationProvider;

    const controller = new AbortController();
    activeController = controller;
    activeScopeRef = scope;

    const onScopeAbort = () => controller.abort();
    scope.signal.addEventListener('abort', onScopeAbort, { once: true });

    void serveEvccEnergyScope(provider, readWorkspace, controller.signal)
      .catch(() => {
        // Provider unavailable or integration.provide not granted on this session.
      })
      .finally(() => {
        scope.signal.removeEventListener('abort', onScopeAbort);
        if (activeController === controller) {
          activeController = null;
          activeScopeRef = null;
        }
      });
  };

  const onScopeChange = (event: Event): void => {
    const detail = (event as CustomEvent<{ scope?: NimiAppScope | null }>).detail;
    startForScope(detail?.scope ?? null);
  };

  const onDisconnected = (): void => {
    stopCurrent();
  };

  const onRevoked = (): void => {
    stopCurrent();
  };

  const bind = (shell: NimiShellElement): void => {
    if (disposed || boundShell === shell) return;
    boundShell = shell;
    shell.addEventListener('nimi:scope-change', onScopeChange);
    shell.addEventListener('nimi:disconnected', onDisconnected);
    shell.addEventListener('nimi:revoked', onRevoked);
    startForScope(shell.scope);
  };

  const immediate = options.shell ?? getNimiShell();
  if (immediate) {
    bind(immediate);
  } else if (typeof document !== 'undefined') {
    void waitForNimiShell({ timeoutMs: 15_000 })
      .then((shell) => bind(shell))
      .catch(() => undefined);
  }

  return () => {
    disposed = true;
    stopCurrent();
    if (boundShell) {
      boundShell.removeEventListener('nimi:scope-change', onScopeChange);
      boundShell.removeEventListener('nimi:disconnected', onDisconnected);
      boundShell.removeEventListener('nimi:revoked', onRevoked);
      boundShell = null;
    }
  };
}
