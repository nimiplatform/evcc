export type ChargeMode = 'off' | 'pv' | 'minpv' | 'now';

export type PhaseConfig = 'auto' | 1 | 3;

export type CurrencyCode = 'EUR' | 'USD';

export type ThemeMode = 'dark' | 'light';

export type TariffPresetId = 'dynamic' | 'tou' | 'flat';

export interface SimulatorInputs {
  /** Hour of day from 0 to 23.75 (e.g., 12.5 = 12:30). */
  readonly hourOfDay: number;
  /** Cloud cover percentage (0 = clear sky, 100 = dense overcast). */
  readonly cloudCoverPct: number;
  /** Base household consumption excluding EVs (kW). */
  readonly homeBaseLoadKw: number;
  /** Home battery state of charge (%). */
  readonly batterySocPct: number;
  /** Home battery usable capacity (kWh). */
  readonly batteryCapacityKwh: number;
  /** Minimum reserve SoC below which battery will not discharge (%). */
  readonly batteryReserveSocPct: number;
  /** Installed rooftop PV array peak rating (kWp). */
  readonly pvPeakKw: number;
  /** Grid export feed-in remuneration rate (currency/kWh). */
  readonly feedInTariff: number;
}

export interface LoadpointState {
  readonly id: string;
  readonly title: string;
  readonly vehicleName: string;
  readonly batteryCapacityKwh: number;
  readonly currentSocPct: number;
  readonly targetSocPct: number;
  readonly mode: ChargeMode;
  readonly connected: boolean;
  readonly minCurrentA: number;
  readonly maxCurrentA: number;
  readonly phasesConfigured: PhaseConfig;
  /** Target departure wall-clock time in HH:MM 24h format. */
  readonly departureTime: string;
  readonly departureEnabled: boolean;
  /** Maximum acceptable dynamic grid price (currency/kWh) for smart planning. */
  readonly maxGridPrice: number;
  /** Energy already added in the current plugged-in session (kWh). */
  readonly sessionAddedKwh: number;
  /** Solar fraction of the current plugged-in session (%). */
  readonly sessionSolarPct: number;
}

export interface LoadpointPowerResult {
  readonly loadpointId: string;
  readonly chargingPowerKw: number;
  readonly activePhases: 0 | 1 | 3;
  readonly currentAmps: number;
  readonly remainingKwh: number;
  readonly estimatedMinutesToTarget: number | null;
  readonly estimatedCompletionTime: string | null;
  readonly chargingActive: boolean;
  readonly statusLabel: string;
}

export interface EnergyFlowSnapshot {
  readonly pvProductionKw: number;
  readonly homeLoadKw: number;
  readonly evTotalKw: number;
  /** Signed battery power: > 0 charging, < 0 discharging. */
  readonly batteryPowerKw: number;
  readonly batteryChargeKw: number;
  readonly batteryDischargeKw: number;
  /** Signed grid power: > 0 importing, < 0 exporting. */
  readonly gridPowerKw: number;
  readonly gridImportKw: number;
  readonly gridExportKw: number;
  readonly pvToHomeKw: number;
  readonly pvToEvKw: number;
  readonly pvToBatteryKw: number;
  readonly batteryToHomeKw: number;
  readonly batteryToEvKw: number;
  readonly gridToHomeKw: number;
  readonly gridToEvKw: number;
  /** Total demand covered by PV + Home Battery (kW). */
  readonly selfConsumptionKw: number;
  /** Share of total demand covered by PV + Home Battery (%). */
  readonly selfConsumptionPct: number;
  /** Share of EV charging power covered by Solar PV (%). */
  readonly evSolarSharePct: number;
  readonly currentTariffPrice: number;
  readonly loadpoints: readonly LoadpointPowerResult[];
}

export interface HourlyForecastPoint {
  readonly hour: number;
  readonly label: string;
  readonly solarKw: number;
  readonly gridPrice: number;
  readonly gridCo2GPerKwh: number;
  readonly homeLoadKw: number;
}

export type ChargeSlotSource = 'solar' | 'mixed' | 'off-peak';

export interface ChargeSlotRecommendation {
  readonly hour: number;
  readonly label: string;
  readonly solarKw: number;
  readonly evSolarKw: number;
  readonly evGridKw: number;
  readonly evTotalKw: number;
  readonly gridPrice: number;
  readonly solarSharePct: number;
  readonly cost: number;
  readonly co2Kg: number;
  readonly source: ChargeSlotSource;
}

export interface OptimalPlanRequest {
  readonly forecast: readonly HourlyForecastPoint[];
  readonly neededKwh: number;
  readonly maxChargeKw: number;
  readonly currentHour: number;
  readonly departureHour: number;
  readonly maxGridPrice?: number | null;
  readonly publicFastRate?: number;
  readonly iceCo2GPerKm?: number;
  readonly vehicleWhPerKm?: number;
}

export interface OptimalPlanResult {
  readonly neededKwh: number;
  readonly achievableKwh: number;
  readonly shortfallKwh: number;
  readonly slots: readonly ChargeSlotRecommendation[];
  readonly totalCost: number;
  readonly baselineFastCost: number;
  readonly estimatedSavings: number;
  readonly weightedSolarSharePct: number;
  readonly totalCo2Kg: number;
  readonly co2AvoidedKg: number;
  readonly averagePricePerKwh: number;
  readonly eligibleHoursCount: number;
}

export interface ChargingSession {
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
  readonly publicFastRate: number;
  readonly publicSavings: number;
  readonly co2AvoidedKg: number;
  readonly odometerKm: number;
  readonly notes: string;
}

export interface AiChargePlanProposal {
  readonly loadpointId?: string;
  readonly mode: ChargeMode;
  readonly targetSocPct: number;
  readonly departureTime: string;
  readonly maxGridPrice: number;
  readonly estimatedCost: number;
  readonly estimatedSolarSharePct: number;
  readonly rationale: string;
  readonly scheduleTips: readonly string[];
  readonly generatedAt: string;
  readonly rawText: string;
}

export interface AiSolarAuditReport {
  readonly score: number;
  readonly headline: string;
  readonly findings: readonly string[];
  readonly recommendations: readonly {
    readonly title: string;
    readonly impact: string;
    readonly detail: string;
  }[];
  readonly suggestedMode?: ChargeMode;
  readonly suggestedMaxGridPrice?: number;
  readonly generatedAt: string;
  readonly rawText: string;
}

export interface EvccWorkspace {
  readonly version: 1;
  readonly siteTitle: string;
  readonly theme: ThemeMode;
  readonly currency: CurrencyCode;
  readonly tariffPreset: TariffPresetId;
  readonly publicFastRate: number;
  readonly gridCo2GPerKwh: number;
  readonly simulator: SimulatorInputs;
  readonly loadpoints: readonly LoadpointState[];
  readonly activeLoadpointId: string;
  readonly hourlyForecast: readonly HourlyForecastPoint[];
  readonly sessions: readonly ChargingSession[];
  readonly lastAiPlan: AiChargePlanProposal | null;
  readonly lastAiAudit: AiSolarAuditReport | null;
}

export interface SessionsLedgerSummary {
  readonly sessionCount: number;
  readonly totalEnergyKwh: number;
  readonly weightedSolarSharePct: number;
  readonly totalSolarKwh: number;
  readonly totalGridKwh: number;
  readonly totalGridCost: number;
  readonly totalPublicCostEquivalent: number;
  readonly totalPublicSavings: number;
  readonly totalCo2AvoidedKg: number;
  readonly averageEffectiveRate: number;
}
