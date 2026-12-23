import type {
  NimiLocalAppTextMessage,
  NimiLocalAppTextTurnEvent,
  NimiLocalAppTextTurnInput,
} from '@nimiplatform/sdk/app';
import type { EvccLiveSnapshot } from '../evcc/types';
import {
  EVCC_AI_MAX_TOKENS,
  getAccountEpoch,
  getRequireRuntimeFn,
  isNimiConnectionRequiredResult,
  registerActiveNimiOperation,
  SLOT_ENERGY_OPTIMIZER,
  type RequireRuntimeFn,
} from './runtime';

export const STRATEGIST_SAFETY_NOTICE =
  'Read-Only Hardware Advisory — AI Tariff & Charging Plan Advisor analyzes live evcc telemetry and dynamic tariffs, but NEVER modifies charger mode, current, phases, SoC limits, or battery controls.';

export const STRATEGIST_QUICK_PROMPTS = [
  {
    id: 'surplus-plan',
    label: 'Solar surplus vs grid plan',
    prompt:
      'Review my live PV power, grid import/export, battery SoC, and upcoming grid tariffs to recommend the lowest-cost EV charging window.',
  },
  {
    id: 'session-audit',
    label: 'Audit solar share & CO2',
    prompt:
      'Analyze my recent real charging sessions for solar self-consumption percentage, average cost per kWh, and CO2 intensity.',
  },
  {
    id: 'loadpoint-review',
    label: 'Loadpoint mode check',
    prompt:
      'Check my active loadpoint settings (mode, min/max current, limit SoC) against current solar surplus and explain safe adjustments I can make manually.',
  },
] as const;

export type StrategistStreamResult =
  | { readonly status: 'completed'; readonly text: string }
  | { readonly status: 'canceled'; readonly text: string }
  | { readonly status: 'connection-required' }
  | { readonly status: 'failed'; readonly message: string; readonly text: string };

export interface StreamStrategistOptions {
  readonly prompt: string;
  readonly snapshot: EvccLiveSnapshot | null;
  readonly serverOrigin?: string | null;
  readonly signal?: AbortSignal;
  readonly onDelta?: (chunk: string, fullText: string) => void;
  readonly requireRuntimeFn?: RequireRuntimeFn;
}

export function buildStrategistMessages(
  prompt: string,
  snapshot: EvccLiveSnapshot | null,
  serverOrigin?: string | null,
): readonly NimiLocalAppTextMessage[] {
  const context = snapshot
    ? {
        connected: true,
        serverOrigin: serverOrigin ?? null,
        fetchedAt: snapshot.fetchedAt,
        siteTitle: snapshot.siteTitle,
        evccVersion: snapshot.version,
        currency: snapshot.currency,
        powerFlowsW: {
          pvPowerW: snapshot.pvPowerW,
          gridPowerW: snapshot.gridPowerW,
          homePowerW: snapshot.homePowerW,
          batteryPowerW: snapshot.batteryPowerW,
          batterySocPercent: snapshot.batterySoc,
          batteryMode: snapshot.batteryMode,
        },
        currentTariffs: {
          gridPrice: snapshot.tariffGrid,
          feedInPrice: snapshot.tariffFeedIn,
          co2GramsPerKwh: snapshot.tariffCo2,
        },
        loadpoints: snapshot.loadpoints,
        upcomingTariffSlots: snapshot.gridForecast.slice(0, 16),
        recentSessions: snapshot.sessions.slice(0, 12),
      }
    : {
        connected: false,
        note: 'No live evcc host is currently connected. Do not fabricate solar PV output, tariffs, or vehicle SoC.',
      };

  return [
    {
      role: 'system',
      text: [
        'You are the evcc AI Tariff & Charging Plan Advisor.',
        'STRICT HARDWARE SAFETY BOUNDARY: You are strictly read-only. NEVER claim to have changed charger modes, current limits, phases, SoC limits, or inverter settings.',
        'Base every recommendation strictly on the live evcc telemetry and tariff JSON provided below.',
      ].join('\n'),
    },
    {
      role: 'user',
      text: [
        `Question: ${prompt.trim() || 'Recommend an optimal solar & dynamic-tariff EV charging plan.'}`,
        '',
        'Live evcc Telemetry Context (read-only snapshot, credentials excluded):',
        JSON.stringify(context, null, 2),
      ].join('\n'),
    },
  ];
}

export async function streamStrategistAdvice(
  options: StreamStrategistOptions,
): Promise<StrategistStreamResult> {
  const startEpoch = getAccountEpoch();
  const requireFn = getRequireRuntimeFn(options.requireRuntimeFn);
  const runtime = await requireFn({
    feature: 'AI Tariff & Charging Plan Advisor',
    action: 'ai',
    slotId: SLOT_ENERGY_OPTIMIZER,
    ...(options.signal ? { signal: options.signal } : {}),
  });

  if (startEpoch !== getAccountEpoch()) return { status: 'canceled', text: '' };
  if (isNimiConnectionRequiredResult(runtime) || !runtime.ok) return { status: 'connection-required' };

  const { scope } = runtime;
  if (options.signal?.aborted || scope.signal.aborted) return { status: 'canceled', text: '' };

  const turnInput: NimiLocalAppTextTurnInput = {
    selection: { slotId: SLOT_ENERGY_OPTIMIZER },
    messages: buildStrategistMessages(options.prompt, options.snapshot, options.serverOrigin),
    maxTokens: EVCC_AI_MAX_TOKENS,
    temperature: 0.3,
  };

  let fullText = '';
  let aborted = false;
  let cancelStreamFn: (() => Promise<void>) | null = null;

  const cancelStream = () => {
    if (aborted) return;
    aborted = true;
    void cancelStreamFn?.().catch(() => undefined);
  };

  const unregister = registerActiveNimiOperation(cancelStream);
  options.signal?.addEventListener('abort', cancelStream, { once: true });
  scope.signal.addEventListener('abort', cancelStream, { once: true });

  try {
    const stream = await scope.client.ai.text.streamTurn(turnInput);
    cancelStreamFn = () => Promise.resolve(stream.cancel());

    if (aborted || startEpoch !== getAccountEpoch() || options.signal?.aborted || scope.signal.aborted) {
      await Promise.resolve(stream.cancel()).catch(() => undefined);
      return { status: 'canceled', text: fullText };
    }

    for await (const event of stream as AsyncIterable<NimiLocalAppTextTurnEvent>) {
      if (aborted || startEpoch !== getAccountEpoch() || options.signal?.aborted || scope.signal.aborted) {
        await Promise.resolve(stream.cancel()).catch(() => undefined);
        return { status: 'canceled', text: fullText };
      }
      if (event.type === 'delta' && event.text) {
        fullText += event.text;
        options.onDelta?.(event.text, fullText);
      } else if (event.type === 'failed') {
        const hint = event.actionHint ? ` (${event.actionHint})` : '';
        return {
          status: 'failed',
          message: `${event.reasonCode || 'AI Charging Advisor failed'}${hint}`,
          text: fullText,
        };
      } else if (event.type === 'completed') {
        return startEpoch !== getAccountEpoch()
          ? { status: 'canceled', text: '' }
          : { status: 'completed', text: fullText };
      }
    }
    return aborted || startEpoch !== getAccountEpoch()
      ? { status: 'canceled', text: '' }
      : { status: 'completed', text: fullText };
  } catch (error) {
    if (aborted || startEpoch !== getAccountEpoch() || options.signal?.aborted || scope.signal.aborted) {
      return { status: 'canceled', text: fullText };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
      text: fullText,
    };
  } finally {
    unregister();
    options.signal?.removeEventListener('abort', cancelStream);
    scope.signal.removeEventListener('abort', cancelStream);
  }
}
