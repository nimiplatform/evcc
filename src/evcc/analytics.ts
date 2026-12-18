import { clamp, roundTo } from './physics';
import type {
  ChargeMode,
  ChargingSession,
  EvccWorkspace,
  SessionsLedgerSummary,
} from './types';

export const DEFAULT_ICE_CO2_G_PER_KM = 155;
export const DEFAULT_EV_WH_PER_KM = 180;
export const DEFAULT_SOLAR_LIFECYCLE_G_PER_KWH = 20;

/**
 * Computes grid spend, public DC fast-charger savings, and CO2 avoided (kg)
 * for a single EV charging session.
 */
export function computeSessionMetrics(input: {
  readonly energyKwh: number;
  readonly solarSharePct: number;
  readonly gridPricePerKwh: number;
  readonly publicFastRate: number;
  readonly gridCo2GPerKwh: number;
}): {
  readonly gridCost: number;
  readonly publicSavings: number;
  readonly co2AvoidedKg: number;
} {
  const energy = Math.max(0, input.energyKwh);
  const solarFrac = clamp(input.solarSharePct, 0, 100) / 100;
  const gridKwh = energy * (1 - solarFrac);
  const solarKwh = energy * solarFrac;

  const gridCost = roundTo(gridKwh * Math.max(0, input.gridPricePerKwh), 2);
  const publicEquivalent = energy * Math.max(0, input.publicFastRate);
  const publicSavings = roundTo(Math.max(0, publicEquivalent - gridCost), 2);

  // CO2 avoided comparing solar + home grid EV charging vs equivalent ICE mileage
  const evCo2Kg =
    (solarKwh * DEFAULT_SOLAR_LIFECYCLE_G_PER_KWH +
      gridKwh * Math.max(0, input.gridCo2GPerKwh)) /
    1000;
  const equivalentKm = (energy * 1000) / DEFAULT_EV_WH_PER_KM;
  const iceCo2Kg = (equivalentKm * DEFAULT_ICE_CO2_G_PER_KM) / 1000;
  const co2AvoidedKg = roundTo(Math.max(0, iceCo2Kg - evCo2Kg), 2);

  return { gridCost, publicSavings, co2AvoidedKg };
}

/**
 * Aggregates ledger KPIs across charging sessions.
 */
export function summarizeChargingSessions(
  sessions: readonly ChargingSession[],
): SessionsLedgerSummary {
  if (sessions.length === 0) {
    return {
      sessionCount: 0,
      totalEnergyKwh: 0,
      weightedSolarSharePct: 0,
      totalSolarKwh: 0,
      totalGridKwh: 0,
      totalGridCost: 0,
      totalPublicCostEquivalent: 0,
      totalPublicSavings: 0,
      totalCo2AvoidedKg: 0,
      averageEffectiveRate: 0,
    };
  }

  let totalEnergyKwh = 0;
  let totalSolarKwh = 0;
  let totalGridCost = 0;
  let totalPublicCostEquivalent = 0;
  let totalPublicSavings = 0;
  let totalCo2AvoidedKg = 0;

  for (const s of sessions) {
    const kwh = Math.max(0, s.energyKwh);
    const solarKwh = kwh * (clamp(s.solarSharePct, 0, 100) / 100);
    totalEnergyKwh += kwh;
    totalSolarKwh += solarKwh;
    totalGridCost += s.gridCost;
    totalPublicCostEquivalent += kwh * s.publicFastRate;
    totalPublicSavings += s.publicSavings;
    totalCo2AvoidedKg += s.co2AvoidedKg;
  }

  const totalGridKwh = Math.max(0, totalEnergyKwh - totalSolarKwh);
  const weightedSolarSharePct =
    totalEnergyKwh > 0
      ? Math.round(clamp((totalSolarKwh / totalEnergyKwh) * 100, 0, 100))
      : 0;
  const averageEffectiveRate =
    totalEnergyKwh > 0 ? roundTo(totalGridCost / totalEnergyKwh, 3) : 0;

  return {
    sessionCount: sessions.length,
    totalEnergyKwh: roundTo(totalEnergyKwh, 2),
    weightedSolarSharePct,
    totalSolarKwh: roundTo(totalSolarKwh, 2),
    totalGridKwh: roundTo(totalGridKwh, 2),
    totalGridCost: roundTo(totalGridCost, 2),
    totalPublicCostEquivalent: roundTo(totalPublicCostEquivalent, 2),
    totalPublicSavings: roundTo(totalPublicSavings, 2),
    totalCo2AvoidedKg: roundTo(totalCo2AvoidedKg, 2),
    averageEffectiveRate,
  };
}

function escapeCsvCell(raw: string | number): string {
  const str = String(raw);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Exports charging sessions as RFC-4180 CSV with UTF-8 header row.
 */
export function exportSessionsCsv(sessions: readonly ChargingSession[]): string {
  const header = [
    'ID',
    'Started At',
    'Ended At',
    'Loadpoint',
    'Vehicle',
    'Mode',
    'Energy (kWh)',
    'Solar Share (%)',
    'Grid Rate',
    'Grid Cost',
    'Public Fast Rate',
    'Savings vs Public',
    'CO2 Avoided (kg)',
    'Odometer (km)',
    'Notes',
  ];

  const rows = sessions.map((s) =>
    [
      s.id,
      s.startedAt,
      s.endedAt,
      s.loadpointTitle,
      s.vehicleName,
      s.mode,
      s.energyKwh.toFixed(2),
      Math.round(s.solarSharePct),
      s.gridPricePerKwh.toFixed(3),
      s.gridCost.toFixed(2),
      s.publicFastRate.toFixed(2),
      s.publicSavings.toFixed(2),
      s.co2AvoidedKg.toFixed(2),
      Math.round(s.odometerKm),
      s.notes,
    ]
      .map(escapeCsvCell)
      .join(','),
  );

  return [header.join(','), ...rows].join('\r\n');
}

export function exportWorkspaceJson(workspace: EvccWorkspace): string {
  return JSON.stringify(workspace, null, 2);
}

const VALID_MODES = new Set<ChargeMode>(['off', 'pv', 'minpv', 'now']);

export function parseWorkspaceJson(raw: string): EvccWorkspace | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.version !== 1) return null;
    if (!obj.simulator || typeof obj.simulator !== 'object') return null;
    if (!Array.isArray(obj.loadpoints) || obj.loadpoints.length === 0) return null;
    if (!Array.isArray(obj.hourlyForecast) || obj.hourlyForecast.length !== 24) return null;
    if (!Array.isArray(obj.sessions)) return null;

    // Validate loadpoints have valid charge modes
    for (const lp of obj.loadpoints) {
      if (!lp || typeof lp !== 'object') return null;
      const l = lp as Record<string, unknown>;
      if (typeof l.id !== 'string' || typeof l.vehicleName !== 'string') return null;
      if (!VALID_MODES.has(l.mode as ChargeMode)) return null;
    }

    return parsed as EvccWorkspace;
  } catch {
    return null;
  }
}
