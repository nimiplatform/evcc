import type {
  ChargeMode,
  EnergyFlowSnapshot,
  EvccWorkspace,
  LoadpointPowerResult,
  LoadpointState,
} from './types';

export const MAINS_VOLTAGE_V = 230;
export const BATTERY_MAX_CHARGE_KW = 5.0;
export const BATTERY_MAX_DISCHARGE_KW = 5.0;
export const SOLAR_SUNRISE_HOUR = 5.5;
export const SOLAR_SUNSET_HOUR = 20.5;

export function roundKw(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function formatHourToClock(hourFloat: number): string {
  const normalized = ((hourFloat % 24) + 24) % 24;
  const totalMinutes = Math.round(normalized * 60) % (24 * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function formatDurationMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) {
    return '—';
  }
  const rounded = Math.ceil(minutes);
  const h = Math.floor(rounded / 60);
  const m = rounded % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/**
 * Computes instantaneous rooftop Solar PV generation (kW) using a smooth
 * sinusoidal daylight irradiance bell curve attenuated by cloud cover.
 */
export function computeSolarPvKw(
  hourOfDay: number,
  cloudCoverPct: number,
  pvPeakKw: number,
): number {
  const safePeak = Math.max(0, pvPeakKw);
  if (safePeak === 0) return 0;

  const hour = ((hourOfDay % 24) + 24) % 24;
  if (hour <= SOLAR_SUNRISE_HOUR || hour >= SOLAR_SUNSET_HOUR) {
    return 0;
  }

  const daylightProgress =
    (hour - SOLAR_SUNRISE_HOUR) / (SOLAR_SUNSET_HOUR - SOLAR_SUNRISE_HOUR);
  // Smooth bell curve peaking cleanly at solar noon (13:00)
  const elevationFactor = Math.pow(Math.sin(Math.PI * daylightProgress), 1.35);
  const cloudFraction = clamp(cloudCoverPct, 0, 100) / 100;
  // Diffuse sky irradiance still yields ~18% output under dense clouds
  const weatherTransmission = 1 - cloudFraction * 0.82;
  const thermalDerating = 0.94;

  return roundKw(safePeak * elevationFactor * weatherTransmission * thermalDerating);
}

/**
 * Computes the rated AC power limits for a loadpoint given its min/max current
 * and configured phase topology (auto 1P/3P, 1P-only, or 3P-only).
 */
export function getLoadpointElectricalLimits(lp: LoadpointState): {
  readonly min1pKw: number;
  readonly max1pKw: number;
  readonly min3pKw: number;
  readonly max3pKw: number;
  readonly minChargeKw: number;
  readonly maxChargeKw: number;
} {
  const minA = clamp(lp.minCurrentA, 6, 32);
  const maxA = clamp(lp.maxCurrentA, minA, 32);
  const min1pKw = roundKw((1 * minA * MAINS_VOLTAGE_V) / 1000);
  const max1pKw = roundKw((1 * maxA * MAINS_VOLTAGE_V) / 1000);
  const min3pKw = roundKw((3 * minA * MAINS_VOLTAGE_V) / 1000);
  const max3pKw = roundKw((3 * maxA * MAINS_VOLTAGE_V) / 1000);

  if (lp.phasesConfigured === 1) {
    return {
      min1pKw,
      max1pKw,
      min3pKw,
      max3pKw,
      minChargeKw: min1pKw,
      maxChargeKw: max1pKw,
    };
  }
  if (lp.phasesConfigured === 3) {
    return {
      min1pKw,
      max1pKw,
      min3pKw,
      max3pKw,
      minChargeKw: min3pKw,
      maxChargeKw: max3pKw,
    };
  }
  return {
    min1pKw,
    max1pKw,
    min3pKw,
    max3pKw,
    minChargeKw: min1pKw,
    maxChargeKw: max3pKw,
  };
}

/**
 * Quantizes an available power budget (kW) into authentic IEC 61851 / evcc
 * 1-phase or 3-phase wallbox amperage (0.1 A resolution), never exceeding
 * `budgetKw` when `strictBudget` is true (pure PV surplus mode).
 */
export function quantizeWallboxPower(
  lp: LoadpointState,
  budgetKw: number,
  strictBudget: boolean,
): { readonly powerKw: number; readonly phases: 0 | 1 | 3; readonly amps: number } {
  const limits = getLoadpointElectricalLimits(lp);
  const minA = clamp(lp.minCurrentA, 6, 32);
  const maxA = clamp(lp.maxCurrentA, minA, 32);

  if (budgetKw <= 0) {
    return { powerKw: 0, phases: 0, amps: 0 };
  }

  // Decide active phase count
  let phases: 0 | 1 | 3 = 0;
  if (lp.phasesConfigured === 3) {
    if (budgetKw >= limits.min3pKw || !strictBudget) {
      phases = 3;
    }
  } else if (lp.phasesConfigured === 1) {
    if (budgetKw >= limits.min1pKw || !strictBudget) {
      phases = 1;
    }
  } else {
    // Auto 1P/3P switching: switch to 3P at >= min3pKw (4.14 kW at 6A)
    if (budgetKw >= limits.min3pKw) {
      phases = 3;
    } else if (budgetKw >= limits.min1pKw || !strictBudget) {
      phases = 1;
    }
  }

  if (phases === 0) {
    return { powerKw: 0, phases: 0, amps: 0 };
  }

  const rawAmps = (budgetKw * 1000) / (phases * MAINS_VOLTAGE_V);
  const steppedAmps = strictBudget
    ? Math.floor(rawAmps * 10) / 10
    : Math.round(rawAmps * 10) / 10;
  const clampedAmps = clamp(steppedAmps, minA, maxA);
  const powerKw = roundKw((phases * clampedAmps * MAINS_VOLTAGE_V) / 1000);

  if (strictBudget && powerKw > budgetKw + 0.001) {
    return { powerKw: 0, phases: 0, amps: 0 };
  }

  return {
    powerKw,
    phases,
    amps: roundTo(clampedAmps, 1),
  };
}

export function getChargeModeLabel(mode: ChargeMode): string {
  switch (mode) {
    case 'off':
      return 'Off';
    case 'pv':
      return 'PV';
    case 'minpv':
      return 'Min+PV';
    case 'now':
      return 'Fast';
  }
}

function getStatusLabel(
  lp: LoadpointState,
  chargingActive: boolean,
  powerKw: number,
  remainingKwh: number,
): string {
  if (!lp.connected) return 'Disconnected';
  if (lp.mode === 'off') return 'Charging disabled';
  if (remainingKwh <= 0.05) return `Target ${lp.targetSocPct}% reached`;
  if (!chargingActive) return 'Waiting for solar surplus';
  if (lp.mode === 'pv') return `Solar charging · ${powerKw.toFixed(1)} kW`;
  if (lp.mode === 'minpv') return `Min+PV charging · ${powerKw.toFixed(1)} kW`;
  return `Fast charging · ${powerKw.toFixed(1)} kW`;
}

/**
 * Computes the complete instantaneous Home Energy Management snapshot with
 * strict energy conservation:
 *   pvProductionKw + gridImportKw + batteryDischargeKw
 *     === homeLoadKw + evTotalKw + batteryChargeKw + gridExportKw
 */
export function computeEnergyFlow(workspace: EvccWorkspace): EnergyFlowSnapshot {
  const { simulator, loadpoints, activeLoadpointId, hourlyForecast } = workspace;
  const pvProductionKw = computeSolarPvKw(
    simulator.hourOfDay,
    simulator.cloudCoverPct,
    simulator.pvPeakKw,
  );
  const homeLoadKw = roundKw(Math.max(0, simulator.homeBaseLoadKw));

  const currentHourIdx = Math.floor(((simulator.hourOfDay % 24) + 24) % 24);
  const currentTariffPrice =
    hourlyForecast.find((h) => h.hour === currentHourIdx)?.gridPrice ?? 0.24;

  // Order loadpoints so the active (primary) loadpoint receives solar priority first
  const orderedIds = [
    ...loadpoints.filter((lp) => lp.id === activeLoadpointId).map((lp) => lp.id),
    ...loadpoints.filter((lp) => lp.id !== activeLoadpointId).map((lp) => lp.id),
  ];
  const byId = new Map(loadpoints.map((lp) => [lp.id, lp]));

  // Pass 1: Determine which loadpoints can accept charge and compute mandatory floors
  const remainingByLp = new Map<string, number>();
  const floorByLp = new Map<string, number>();
  let totalMandatoryEvKw = 0;

  for (const id of orderedIds) {
    const lp = byId.get(id)!;
    const neededSocPct = Math.max(0, lp.targetSocPct - lp.currentSocPct);
    const remainingKwh = roundKw((neededSocPct / 100) * lp.batteryCapacityKwh);
    remainingByLp.set(id, remainingKwh);

    const canCharge = lp.connected && lp.mode !== 'off' && remainingKwh > 0.05;
    if (!canCharge) {
      floorByLp.set(id, 0);
      continue;
    }

    const limits = getLoadpointElectricalLimits(lp);
    if (lp.mode === 'now') {
      floorByLp.set(id, limits.maxChargeKw);
      totalMandatoryEvKw += limits.maxChargeKw;
    } else if (lp.mode === 'minpv') {
      floorByLp.set(id, limits.minChargeKw);
      totalMandatoryEvKw += limits.minChargeKw;
    } else {
      floorByLp.set(id, 0);
    }
  }

  // Pass 2: Allocate remaining PV surplus across PV & Min+PV loadpoints
  let availableSurplusKw = Math.max(0, pvProductionKw - homeLoadKw - totalMandatoryEvKw);
  const allocatedByLp = new Map<
    string,
    { powerKw: number; phases: 0 | 1 | 3; amps: number }
  >();

  for (const id of orderedIds) {
    const lp = byId.get(id)!;
    const remainingKwh = remainingByLp.get(id) ?? 0;
    const canCharge = lp.connected && lp.mode !== 'off' && remainingKwh > 0.05;

    if (!canCharge) {
      allocatedByLp.set(id, { powerKw: 0, phases: 0, amps: 0 });
      continue;
    }

    const limits = getLoadpointElectricalLimits(lp);
    if (lp.mode === 'now') {
      const q = quantizeWallboxPower(lp, limits.maxChargeKw, false);
      allocatedByLp.set(id, q);
    } else if (lp.mode === 'minpv') {
      const floorKw = floorByLp.get(id) ?? limits.minChargeKw;
      const desiredBudget = Math.min(limits.maxChargeKw, floorKw + availableSurplusKw);
      const q = quantizeWallboxPower(lp, desiredBudget, false);
      const extraUsed = Math.max(0, q.powerKw - floorKw);
      availableSurplusKw = Math.max(0, availableSurplusKw - extraUsed);
      allocatedByLp.set(id, q);
    } else {
      // Pure PV surplus mode: strictly never exceed available PV surplus
      const desiredBudget = Math.min(limits.maxChargeKw, availableSurplusKw);
      const q = quantizeWallboxPower(lp, desiredBudget, true);
      availableSurplusKw = Math.max(0, availableSurplusKw - q.powerKw);
      allocatedByLp.set(id, q);
    }
  }

  // Build LoadpointPowerResult array in original workspace order
  const loadpointResults: LoadpointPowerResult[] = loadpoints.map((lp) => {
    const alloc = allocatedByLp.get(lp.id) ?? { powerKw: 0, phases: 0 as const, amps: 0 };
    const remainingKwh = remainingByLp.get(lp.id) ?? 0;
    const chargingActive = alloc.powerKw > 0.05;
    const estimatedMinutesToTarget =
      chargingActive && remainingKwh > 0.05
        ? Math.ceil((remainingKwh / alloc.powerKw) * 60)
        : null;
    const estimatedCompletionTime =
      estimatedMinutesToTarget !== null
        ? formatHourToClock(simulator.hourOfDay + estimatedMinutesToTarget / 60)
        : null;

    return {
      loadpointId: lp.id,
      chargingPowerKw: alloc.powerKw,
      activePhases: alloc.phases,
      currentAmps: alloc.amps,
      remainingKwh: roundTo(remainingKwh, 2),
      estimatedMinutesToTarget,
      estimatedCompletionTime,
      chargingActive,
      statusLabel: getStatusLabel(lp, chargingActive, alloc.powerKw, remainingKwh),
    };
  });

  const evTotalKw = roundKw(
    loadpointResults.reduce((sum, item) => sum + item.chargingPowerKw, 0),
  );

  // Pass 3: Exact Power-Balance Conservation across PV, Home, EV, Battery, Grid
  const pvToHomeKw = roundKw(Math.min(pvProductionKw, homeLoadKw));
  const pvAfterHome = Math.max(0, pvProductionKw - pvToHomeKw);
  const pvToEvKw = roundKw(Math.min(pvAfterHome, evTotalKw));
  const pvRemaining = Math.max(0, pvAfterHome - pvToEvKw);

  const batteryCanCharge = simulator.batterySocPct < 100;
  const batteryChargeKw =
    pvRemaining > 0 && batteryCanCharge
      ? roundKw(Math.min(pvRemaining, BATTERY_MAX_CHARGE_KW))
      : 0;
  const pvToBatteryKw = batteryChargeKw;
  const gridExportKw = roundKw(Math.max(0, pvRemaining - batteryChargeKw));

  const homeDeficit = Math.max(0, homeLoadKw - pvToHomeKw);
  const evDeficit = Math.max(0, evTotalKw - pvToEvKw);
  const totalDeficit = homeDeficit + evDeficit;

  const batteryCanDischarge = simulator.batterySocPct > simulator.batteryReserveSocPct;
  const batteryDischargeKw =
    totalDeficit > 0 && batteryCanDischarge
      ? roundKw(Math.min(totalDeficit, BATTERY_MAX_DISCHARGE_KW))
      : 0;

  const batteryToHomeKw = roundKw(Math.min(batteryDischargeKw, homeDeficit));
  const batteryToEvKw = roundKw(Math.max(0, batteryDischargeKw - batteryToHomeKw));

  const gridToHomeKw = roundKw(Math.max(0, homeDeficit - batteryToHomeKw));
  const gridToEvKw = roundKw(Math.max(0, evDeficit - batteryToEvKw));
  const gridImportKw = roundKw(gridToHomeKw + gridToEvKw);

  const batteryPowerKw = roundKw(batteryChargeKw - batteryDischargeKw);
  const gridPowerKw = roundKw(gridImportKw - gridExportKw);

  const totalDemandKw = homeLoadKw + evTotalKw;
  const selfConsumptionKw = roundKw(pvToHomeKw + pvToEvKw + batteryToHomeKw + batteryToEvKw);
  const selfConsumptionPct =
    totalDemandKw > 0.001
      ? Math.round(clamp((selfConsumptionKw / totalDemandKw) * 100, 0, 100))
      : 100;
  const evSolarSharePct =
    evTotalKw > 0.001
      ? Math.round(clamp((pvToEvKw / evTotalKw) * 100, 0, 100))
      : 0;

  return {
    pvProductionKw,
    homeLoadKw,
    evTotalKw,
    batteryPowerKw,
    batteryChargeKw,
    batteryDischargeKw,
    gridPowerKw,
    gridImportKw,
    gridExportKw,
    pvToHomeKw,
    pvToEvKw,
    pvToBatteryKw,
    batteryToHomeKw,
    batteryToEvKw,
    gridToHomeKw,
    gridToEvKw,
    selfConsumptionKw,
    selfConsumptionPct,
    evSolarSharePct,
    currentTariffPrice,
    loadpoints: loadpointResults,
  };
}
