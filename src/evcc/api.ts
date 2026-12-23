import type {
  EvccChargeMode,
  EvccChargingSession,
  EvccLiveSnapshot,
  EvccLoadpointState,
  EvccTariffRate,
} from './types';

export const EVCC_USER_CONFIRMED_HEADER = 'x-evcc-user-confirmed';

export class EvccApiError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'EvccApiError';
    this.statusCode = statusCode;
  }
}

async function requestJson<T>(
  proxyBaseUrl: string,
  endpointPath: string,
  options: {
    readonly method?: 'GET' | 'POST';
    readonly userConfirmed?: boolean;
    readonly signal?: AbortSignal;
    readonly fetchImpl?: typeof fetch;
  } = {},
): Promise<T> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.userConfirmed) headers[EVCC_USER_CONFIRMED_HEADER] = 'true';

  const base = proxyBaseUrl.replace(/\/+$/u, '');
  const res = await fetchImpl(`${base}${endpointPath}`, {
    method: options.method ?? 'GET',
    headers,
    signal: options.signal,
  });

  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as { error?: unknown } | null;
    const message =
      typeof errBody?.error === 'string' ? errBody.error : `evcc API returned HTTP ${res.status}`;
    throw new EvccApiError(message, res.status);
  }
  return (await res.json()) as T;
}

function toFinite(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function unwrapEvccResult(raw: unknown): unknown {
  if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'result' in (raw as Record<string, unknown>)) {
    return (raw as Record<string, unknown>).result;
  }
  return raw;
}

function parseLoadpoint(raw: Record<string, unknown>, index: number): EvccLoadpointState {
  const rawMode = typeof raw.mode === 'string' ? raw.mode.toLowerCase() : 'off';
  const mode: EvccChargeMode =
    rawMode === 'now' || rawMode === 'minpv' || rawMode === 'pv' || rawMode === 'smart'
      ? rawMode
      : 'off';

  const rawLimitSoc = toFinite(raw.limitSoc);
  const effectiveLimitSoc = toFinite(raw.effectiveLimitSoc);
  const vehicleLimitSoc = toFinite(raw.vehicleLimitSoc);
  const limitSoc =
    rawLimitSoc !== null && rawLimitSoc > 0
      ? rawLimitSoc
      : effectiveLimitSoc !== null && effectiveLimitSoc > 0
        ? effectiveLimitSoc
        : vehicleLimitSoc !== null && vehicleLimitSoc > 0
          ? vehicleLimitSoc
          : 100;

  return {
    id: index + 1,
    title: typeof raw.title === 'string' && raw.title ? raw.title : `Loadpoint ${index + 1}`,
    mode,
    connected: Boolean(raw.connected),
    charging: Boolean(raw.charging),
    chargePowerW: toFinite(raw.chargePower) ?? 0,
    chargedEnergyWh: toFinite(raw.chargedEnergy) ?? 0,
    activePhases: toFinite(raw.phasesActive) ?? toFinite(raw.activePhases) ?? 0,
    phasesConfigured: toFinite(raw.phasesConfigured) ?? 0,
    minCurrentA: toFinite(raw.minCurrent) ?? 6,
    maxCurrentA: toFinite(raw.maxCurrent) ?? 16,
    limitSoc,
    vehicleName: typeof raw.vehicleName === 'string' && raw.vehicleName ? raw.vehicleName : null,
    vehicleTitle: typeof raw.vehicleTitle === 'string' && raw.vehicleTitle ? raw.vehicleTitle : null,
    vehicleSoc: toFinite(raw.vehicleSoc),
    vehicleRangeKm: toFinite(raw.vehicleRange),
  };
}

function parseTariffRates(raw: unknown): EvccTariffRate[] {
  const unwrapped = unwrapEvccResult(raw);
  const rates =
    unwrapped && typeof unwrapped === 'object' && !Array.isArray(unwrapped)
      ? (unwrapped as { rates?: unknown }).rates
      : unwrapped;
  if (!Array.isArray(rates)) return [];
  return rates
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      start: typeof item.start === 'string' ? item.start : '',
      end: typeof item.end === 'string' ? item.end : '',
      value: toFinite(item.value) ?? toFinite(item.price) ?? 0,
    }));
}

function parseSessions(raw: unknown): EvccChargingSession[] {
  const unwrapped = unwrapEvccResult(raw);
  if (!Array.isArray(unwrapped)) return [];
  return unwrapped
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item, idx) => ({
      id: toFinite(item.id) ?? idx + 1,
      created: typeof item.created === 'string' ? item.created : '',
      finished: typeof item.finished === 'string' ? item.finished : '',
      loadpoint: typeof item.loadpoint === 'string' ? item.loadpoint : 'Loadpoint',
      vehicle: typeof item.vehicle === 'string' ? item.vehicle : 'Guest Vehicle',
      chargedEnergyKwh: toFinite(item.chargedEnergy) ?? 0,
      solarPercentage: toFinite(item.solarPercentage),
      price: toFinite(item.price),
      co2PerKWh: toFinite(item.co2PerKWh),
    }));
}

export async function fetchEvccLiveSnapshot(
  proxyBaseUrl: string,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {},
): Promise<EvccLiveSnapshot> {
  const [stateRaw, tariffGridRaw, sessionsRaw] = await Promise.all([
    requestJson<unknown>(proxyBaseUrl, '/api/state', options),
    requestJson<unknown>(proxyBaseUrl, '/api/tariff/grid', options).catch(() => null),
    requestJson<unknown>(proxyBaseUrl, '/api/sessions', options).catch(() => []),
  ]);

  const state = (unwrapEvccResult(stateRaw) ?? {}) as Record<string, unknown>;
  const gridObj = state.grid && typeof state.grid === 'object' ? (state.grid as Record<string, unknown>) : null;
  const batteryObj =
    state.battery && typeof state.battery === 'object' ? (state.battery as Record<string, unknown>) : null;
  const rawLoadpoints = Array.isArray(state.loadpoints) ? state.loadpoints : [];

  return {
    fetchedAt: new Date().toISOString(),
    siteTitle: typeof state.siteTitle === 'string' && state.siteTitle ? state.siteTitle : 'evcc Site',
    version: typeof state.version === 'string' ? state.version : 'unknown',
    currency: typeof state.currency === 'string' && state.currency ? state.currency : 'EUR',
    pvPowerW: toFinite(state.pvPower) ?? 0,
    gridPowerW: toFinite(gridObj?.power) ?? toFinite(state.gridPower) ?? 0,
    homePowerW: toFinite(state.homePower) ?? 0,
    batteryPowerW: toFinite(batteryObj?.power) ?? toFinite(state.batteryPower) ?? 0,
    batterySoc: toFinite(batteryObj?.soc) ?? toFinite(state.batterySoc),
    batteryMode: typeof state.batteryMode === 'string' ? state.batteryMode : null,
    tariffGrid: toFinite(state.tariffGrid),
    tariffFeedIn: toFinite(state.tariffFeedIn),
    tariffCo2: toFinite(state.tariffCo2),
    loadpoints: rawLoadpoints
      .filter((lp): lp is Record<string, unknown> => Boolean(lp && typeof lp === 'object'))
      .map(parseLoadpoint),
    gridForecast: parseTariffRates(tariffGridRaw),
    sessions: parseSessions(sessionsRaw),
  };
}

export async function setLoadpointMode(
  proxyBaseUrl: string,
  loadpointId: number,
  mode: EvccChargeMode,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {},
): Promise<unknown> {
  return requestJson(proxyBaseUrl, `/api/loadpoints/${loadpointId}/mode/${mode}`, {
    ...options,
    method: 'POST',
    userConfirmed: true,
  });
}

export async function setLoadpointMaxCurrent(
  proxyBaseUrl: string,
  loadpointId: number,
  amps: number,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {},
): Promise<unknown> {
  return requestJson(proxyBaseUrl, `/api/loadpoints/${loadpointId}/maxcurrent/${Math.round(amps)}`, {
    ...options,
    method: 'POST',
    userConfirmed: true,
  });
}

export async function setLoadpointLimitSoc(
  proxyBaseUrl: string,
  loadpointId: number,
  soc: number,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {},
): Promise<unknown> {
  return requestJson(proxyBaseUrl, `/api/loadpoints/${loadpointId}/limitsoc/${Math.round(soc)}`, {
    ...options,
    method: 'POST',
    userConfirmed: true,
  });
}

export async function setVehicleMinSoc(
  proxyBaseUrl: string,
  vehicleName: string,
  soc: number,
  options: { readonly signal?: AbortSignal; readonly fetchImpl?: typeof fetch } = {},
): Promise<unknown> {
  return requestJson(
    proxyBaseUrl,
    `/api/vehicles/${encodeURIComponent(vehicleName)}/minsoc/${Math.round(soc)}`,
    {
      ...options,
      method: 'POST',
      userConfirmed: true,
    },
  );
}
