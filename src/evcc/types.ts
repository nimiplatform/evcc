export type EvccAuthMode = 'none' | 'api-key' | 'cookie';
export type EvccChargeMode = 'off' | 'now' | 'minpv' | 'pv' | 'smart';

export interface EvccConnectionInfo {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly authMode: EvccAuthMode;
  readonly label: string;
  readonly hasSecret: boolean;
  readonly updatedAt: string;
  readonly sessionOnly: boolean;
  readonly proxyBaseUrl: string;
}

export interface EvccReconnectHint {
  readonly serverUrl: string;
  readonly label: string;
  readonly authMode: EvccAuthMode;
  readonly reason: 'legacy-plaintext-purged' | 'encryption-unavailable' | 'session-only-reconnect';
}

export interface EvccHardwareSafetyState {
  readonly hardwareControlUnlocked: boolean;
}

export interface EvccConnectionTestResult {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly serverUrl?: string;
  readonly serverOrigin?: string;
  readonly siteTitle?: string;
  readonly version?: string;
  readonly loadpointCount?: number;
  readonly error?: string;
}

export interface EvccHostBridge {
  readonly getConnection: () => Promise<EvccConnectionInfo | null>;
  readonly getReconnectHint: () => Promise<EvccReconnectHint | null>;
  readonly getHardwareSafetyState: () => Promise<EvccHardwareSafetyState>;
  readonly setHardwareControlUnlocked: (unlocked: boolean) => Promise<EvccHardwareSafetyState>;
  readonly testConnection: (input: {
    serverUrl: string;
    authMode?: EvccAuthMode;
    secret?: string;
  }) => Promise<EvccConnectionTestResult>;
  readonly loginAdminAndSave: (input: {
    serverUrl: string;
    password: string;
    label?: string;
  }) => Promise<{ readonly ok: boolean; readonly connection?: EvccConnectionInfo; readonly error?: string }>;
  readonly saveConnection: (input: {
    serverUrl: string;
    authMode?: EvccAuthMode;
    secret?: string;
    label?: string;
  }) => Promise<EvccConnectionInfo>;
  readonly disconnect: () => Promise<{ ok: boolean }>;
}

export interface EvccLoadpointState {
  readonly id: number;
  readonly title: string;
  readonly mode: EvccChargeMode;
  readonly connected: boolean;
  readonly charging: boolean;
  readonly chargePowerW: number;
  readonly chargedEnergyWh: number;
  readonly activePhases: number;
  readonly phasesConfigured: number;
  readonly minCurrentA: number;
  readonly maxCurrentA: number;
  readonly limitSoc: number;
  readonly vehicleName: string | null;
  readonly vehicleTitle: string | null;
  readonly vehicleSoc: number | null;
  readonly vehicleRangeKm: number | null;
}

export interface EvccTariffRate {
  readonly start: string;
  readonly end: string;
  readonly value: number;
}

export interface EvccChargingSession {
  readonly id: number;
  readonly created: string;
  readonly finished: string;
  readonly loadpoint: string;
  readonly vehicle: string;
  readonly chargedEnergyKwh: number;
  readonly solarPercentage: number | null;
  readonly price: number | null;
  readonly co2PerKWh: number | null;
}

export interface EvccLiveSnapshot {
  readonly fetchedAt: string;
  readonly siteTitle: string;
  readonly version: string;
  readonly currency: string;
  readonly pvPowerW: number;
  readonly gridPowerW: number;
  readonly homePowerW: number;
  readonly batteryPowerW: number;
  readonly batterySoc: number | null;
  readonly batteryMode: string | null;
  readonly tariffGrid: number | null;
  readonly tariffFeedIn: number | null;
  readonly tariffCo2: number | null;
  readonly loadpoints: readonly EvccLoadpointState[];
  readonly gridForecast: readonly EvccTariffRate[];
  readonly sessions: readonly EvccChargingSession[];
}
