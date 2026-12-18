import { clamp, computeSolarPvKw, roundKw, roundTo } from './physics';
import type {
  ChargeSlotRecommendation,
  ChargeSlotSource,
  CurrencyCode,
  HourlyForecastPoint,
  OptimalPlanRequest,
  OptimalPlanResult,
  TariffPresetId,
} from './types';

interface EnergyTranche {
  readonly orderIndex: number;
  readonly hour: number;
  readonly kind: 'solar' | 'grid';
  readonly capacityKwh: number;
  readonly marginalCost: number;
  readonly co2GPerKwh: number;
}

/**
 * Builds a realistic 24-hour solar forecast + dynamic electricity tariff profile
 * suitable for immediate offline simulation and exact charging optimization.
 */
export function buildHourlyForecast(
  preset: TariffPresetId,
  pvPeakKw: number = 10.8,
  cloudCoverPct: number = 15,
): readonly HourlyForecastPoint[] {
  // Realistic European/US dynamic day-ahead curve (cheap night wind + midday PV dip + evening peak)
  const dynamicPrices = [
    0.15, 0.12, 0.10, 0.09, 0.10, 0.13,
    0.19, 0.27, 0.31, 0.25, 0.19, 0.16,
    0.14, 0.13, 0.15, 0.20, 0.29, 0.38,
    0.42, 0.40, 0.34, 0.26, 0.20, 0.17,
  ];
  const touPrices = [
    0.12, 0.12, 0.12, 0.12, 0.12, 0.12,
    0.24, 0.24, 0.24, 0.24, 0.24, 0.24,
    0.24, 0.24, 0.24, 0.24, 0.39, 0.39,
    0.39, 0.39, 0.39, 0.24, 0.12, 0.12,
  ];
  const flatPrices = Array.from({ length: 24 }, () => 0.28);

  const gridCo2Curve = [
    240, 210, 195, 185, 190, 220,
    290, 340, 360, 300, 235, 190,
    165, 160, 175, 220, 310, 390,
    420, 410, 360, 310, 275, 255,
  ];

  const homeLoadCurve = [
    0.55, 0.5, 0.48, 0.48, 0.52, 0.65,
    1.15, 1.85, 1.5, 1.15, 1.05, 1.2,
    1.45, 1.35, 1.15, 1.25, 1.75, 2.55,
    2.95, 2.6, 2.05, 1.45, 1.0, 0.72,
  ];

  const selectedPrices =
    preset === 'dynamic' ? dynamicPrices : preset === 'tou' ? touPrices : flatPrices;

  return Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    solarKw: roundTo(computeSolarPvKw(hour + 0.5, cloudCoverPct, pvPeakKw), 2),
    gridPrice: selectedPrices[hour]!,
    gridCo2GPerKwh: gridCo2Curve[hour]!,
    homeLoadKw: homeLoadCurve[hour]!,
  }));
}

export function parseClockToHour(clock: string, fallbackHour: number = 7): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(clock.trim());
  if (!match) return fallbackHour;
  const h = Number.parseInt(match[1]!, 10);
  const m = Number.parseInt(match[2]!, 10);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return fallbackHour;
  }
  return m >= 30 ? (h + 1) % 24 : h;
}

/**
 * Returns the chronologically ordered sequence of forecast hours available from
 * `currentHour` up to (but not including) `departureHour`, wrapping midnight cleanly.
 * If `currentHour === departureHour`, returns a full 24-hour planning horizon.
 */
export function getEligiblePlanningHours(
  currentHour: number,
  departureHour: number,
): readonly number[] {
  const start = ((Math.floor(currentHour) % 24) + 24) % 24;
  const end = ((Math.floor(departureHour) % 24) + 24) % 24;
  const span = end === start ? 24 : (end - start + 24) % 24;
  return Array.from({ length: span }, (_, idx) => (start + idx) % 24);
}

/**
 * Exact lowest-cost 24-hour EV charge-window solver.
 *
 * Splits every eligible hour into two separable linear tranches:
 *  1. Free rooftop solar surplus tranche (`max(0, solarKw - homeLoadKw)` capped by `maxChargeKw`)
 *  2. Dynamic grid import tranche (`maxChargeKw - solarSurplusKw`) priced at `gridPrice`
 *
 * Sorting all eligible tranches globally by exact marginal cost (tie-breaking by
 * lowest grid CO2 intensity and chronological order) yields the provably optimal
 * minimum-cost charging schedule.
 */
export function solveOptimalChargingPlan(
  request: OptimalPlanRequest,
): OptimalPlanResult {
  const neededKwh = Math.max(0, roundTo(request.neededKwh, 2));
  const maxChargeKw = Math.max(0.5, request.maxChargeKw);
  const eligibleHours = getEligiblePlanningHours(request.currentHour, request.departureHour);
  const forecastByHour = new Map(request.forecast.map((pt) => [pt.hour, pt]));

  if (neededKwh <= 0.01 || request.forecast.length === 0) {
    return {
      neededKwh: 0,
      achievableKwh: 0,
      shortfallKwh: 0,
      slots: [],
      totalCost: 0,
      baselineFastCost: 0,
      estimatedSavings: 0,
      weightedSolarSharePct: 0,
      totalCo2Kg: 0,
      co2AvoidedKg: 0,
      averagePricePerKwh: 0,
      eligibleHoursCount: eligibleHours.length,
    };
  }

  const maxPriceCap =
    typeof request.maxGridPrice === 'number' &&
    Number.isFinite(request.maxGridPrice) &&
    request.maxGridPrice > 0
      ? request.maxGridPrice
      : null;

  const tranches: EnergyTranche[] = [];

  eligibleHours.forEach((hour, orderIndex) => {
    const pt = forecastByHour.get(hour);
    if (!pt) return;

    const solarSurplusKw = roundKw(Math.min(maxChargeKw, Math.max(0, pt.solarKw - pt.homeLoadKw)));
    const gridCapacityKw = roundKw(Math.max(0, maxChargeKw - solarSurplusKw));

    if (solarSurplusKw > 0.01) {
      tranches.push({
        orderIndex,
        hour,
        kind: 'solar',
        capacityKwh: solarSurplusKw,
        marginalCost: 0,
        co2GPerKwh: 20, // lifecycle PV gCO2/kWh
      });
    }

    if (gridCapacityKw > 0.01 && (maxPriceCap === null || pt.gridPrice <= maxPriceCap + 1e-6)) {
      tranches.push({
        orderIndex,
        hour,
        kind: 'grid',
        capacityKwh: gridCapacityKw,
        marginalCost: pt.gridPrice,
        co2GPerKwh: pt.gridCo2GPerKwh,
      });
    }
  });

  // Sort globally by exact lowest marginal cost, then lowest carbon intensity, then earliest slot
  tranches.sort((a, b) => {
    if (Math.abs(a.marginalCost - b.marginalCost) > 1e-6) {
      return a.marginalCost - b.marginalCost;
    }
    if (a.co2GPerKwh !== b.co2GPerKwh) {
      return a.co2GPerKwh - b.co2GPerKwh;
    }
    return a.orderIndex - b.orderIndex;
  });

  const allocByOrder = new Map<
    number,
    { hour: number; evSolarKw: number; evGridKw: number }
  >();
  let remaining = neededKwh;

  for (const tranche of tranches) {
    if (remaining <= 0.001) break;
    const take = Math.min(remaining, tranche.capacityKwh);
    const existing = allocByOrder.get(tranche.orderIndex) ?? {
      hour: tranche.hour,
      evSolarKw: 0,
      evGridKw: 0,
    };
    if (tranche.kind === 'solar') {
      existing.evSolarKw = roundKw(existing.evSolarKw + take);
    } else {
      existing.evGridKw = roundKw(existing.evGridKw + take);
    }
    allocByOrder.set(tranche.orderIndex, existing);
    remaining = Math.max(0, roundKw(remaining - take));
  }

  // Reconstruct chronologically sorted optimal slots
  const slots: ChargeSlotRecommendation[] = [];
  let totalSolarKwh = 0;
  let totalGridKwh = 0;
  let totalCost = 0;
  let totalCo2G = 0;

  for (const orderIndex of [...allocByOrder.keys()].sort((a, b) => a - b)) {
    const entry = allocByOrder.get(orderIndex)!;
    const pt = forecastByHour.get(entry.hour);
    if (!pt) continue;
    const evTotalKw = roundTo(entry.evSolarKw + entry.evGridKw, 2);
    if (evTotalKw <= 0.01) continue;

    const solarSharePct = Math.round(clamp((entry.evSolarKw / evTotalKw) * 100, 0, 100));
    const cost = roundTo(entry.evGridKw * pt.gridPrice, 2);
    const slotCo2G = entry.evSolarKw * 20 + entry.evGridKw * pt.gridCo2GPerKwh;
    const source: ChargeSlotSource =
      solarSharePct >= 80 ? 'solar' : solarSharePct >= 20 ? 'mixed' : 'off-peak';

    totalSolarKwh += entry.evSolarKw;
    totalGridKwh += entry.evGridKw;
    totalCost += cost;
    totalCo2G += slotCo2G;

    slots.push({
      hour: pt.hour,
      label: pt.label,
      solarKw: pt.solarKw,
      evSolarKw: roundTo(entry.evSolarKw, 2),
      evGridKw: roundTo(entry.evGridKw, 2),
      evTotalKw,
      gridPrice: pt.gridPrice,
      solarSharePct,
      cost,
      co2Kg: roundTo(slotCo2G / 1000, 2),
      source,
    });
  }

  const achievableKwh = roundTo(totalSolarKwh + totalGridKwh, 2);
  const shortfallKwh = roundTo(Math.max(0, neededKwh - achievableKwh), 2);
  const weightedSolarSharePct =
    achievableKwh > 0 ? Math.round(clamp((totalSolarKwh / achievableKwh) * 100, 0, 100)) : 0;

  // Baseline comparison: charging immediately at evening/peak fast rate (or top-3 peak hours average)
  const sortedPricesDesc = [...request.forecast]
    .map((p) => p.gridPrice)
    .sort((a, b) => b - a);
  const peakReferencePrice =
    sortedPricesDesc.length >= 3
      ? (sortedPricesDesc[0]! + sortedPricesDesc[1]! + sortedPricesDesc[2]!) / 3
      : request.publicFastRate ?? 0.38;

  const baselineFastCost = roundTo(achievableKwh * peakReferencePrice, 2);
  const roundedTotalCost = roundTo(totalCost, 2);
  const estimatedSavings = roundTo(Math.max(0, baselineFastCost - roundedTotalCost), 2);

  // CO2 avoided versus equivalent gasoline ICE vehicle (default 155 g/km at 180 Wh/km EV efficiency)
  const iceCo2GPerKm = request.iceCo2GPerKm ?? 155;
  const vehicleWhPerKm = request.vehicleWhPerKm ?? 180;
  const equivalentKm = (achievableKwh * 1000) / vehicleWhPerKm;
  const iceCo2Kg = (equivalentKm * iceCo2GPerKm) / 1000;
  const totalCo2Kg = roundTo(totalCo2G / 1000, 2);
  const co2AvoidedKg = roundTo(Math.max(0, iceCo2Kg - totalCo2Kg), 2);

  const averagePricePerKwh =
    achievableKwh > 0 ? roundTo(roundedTotalCost / achievableKwh, 3) : 0;

  return {
    neededKwh,
    achievableKwh,
    shortfallKwh,
    slots,
    totalCost: roundedTotalCost,
    baselineFastCost,
    estimatedSavings,
    weightedSolarSharePct,
    totalCo2Kg,
    co2AvoidedKg,
    averagePricePerKwh,
    eligibleHoursCount: eligibleHours.length,
  };
}

export function getCurrencySymbol(currency: CurrencyCode): string {
  return currency === 'USD' ? '$' : '€';
}

export function formatMoney(amount: number, currency: CurrencyCode, decimals: number = 2): string {
  const sym = getCurrencySymbol(currency);
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${sym}${safe.toFixed(decimals)}`;
}
