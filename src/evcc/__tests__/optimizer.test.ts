import { describe, expect, it } from 'vitest';
import {
  buildHourlyForecast,
  getEligiblePlanningHours,
  parseClockToHour,
  solveOptimalChargingPlan,
} from '../optimizer';

describe('24-hour dynamic tariff & solar forecast optimizer', () => {
  it('wraps overnight departure horizons across midnight accurately', () => {
    expect(getEligiblePlanningHours(21, 7)).toEqual([21, 22, 23, 0, 1, 2, 3, 4, 5, 6]);
    expect(getEligiblePlanningHours(10, 10)).toHaveLength(24);
    expect(parseClockToHour('07:30')).toBe(8);
    expect(parseClockToHour('07:15')).toBe(7);
  });

  it('strictly prioritizes free rooftop solar surplus before buying grid energy', () => {
    const forecast = buildHourlyForecast('dynamic', 10.8, 10);
    const plan = solveOptimalChargingPlan({
      forecast,
      neededKwh: 22,
      maxChargeKw: 11.0,
      currentHour: 10,
      departureHour: 18,
      maxGridPrice: 0.25,
    });

    expect(plan.achievableKwh).toBeCloseTo(22, 1);
    expect(plan.shortfallKwh).toBe(0);
    expect(plan.weightedSolarSharePct).toBe(100);
    expect(plan.totalCost).toBe(0);
    expect(plan.estimatedSavings).toBeGreaterThan(7);
  });

  it('picks the exact cheapest overnight off-peak slots when charging after sunset', () => {
    const forecast = buildHourlyForecast('dynamic', 10.8, 15);
    // Overnight 20:00 -> 07:00 (no solar); cheapest dynamic hours are 03 (€0.09, 185g),
    // followed by 04 (€0.10, 190g) ahead of 02 (€0.10, 195g) via CO2 tie-breaker.
    const plan = solveOptimalChargingPlan({
      forecast,
      neededKwh: 22,
      maxChargeKw: 11.0,
      currentHour: 20,
      departureHour: 7,
      maxGridPrice: 0.14,
    });

    expect(plan.achievableKwh).toBeCloseTo(22, 1);
    expect(plan.shortfallKwh).toBe(0);
    const chosenHours = plan.slots.map((s) => s.hour).sort((a, b) => a - b);
    expect(chosenHours).toEqual([3, 4]);
    // 11 kWh @ €0.09 + 11 kWh @ €0.10 = €2.09
    expect(plan.totalCost).toBeCloseTo(2.09, 2);
    expect(plan.estimatedSavings).toBeGreaterThan(6);
    expect(plan.co2AvoidedKg).toBeGreaterThan(12);
  });

  it('enforces maxGridPrice cap and reports exact shortfall when cap is too tight', () => {
    const forecast = buildHourlyForecast('dynamic', 10.8, 15);
    // Overnight with €0.09 cap -> only hour 3 (€0.09) is eligible (max 11 kWh)
    const plan = solveOptimalChargingPlan({
      forecast,
      neededKwh: 25,
      maxChargeKw: 11.0,
      currentHour: 20,
      departureHour: 7,
      maxGridPrice: 0.09,
    });

    expect(plan.slots.map((s) => s.hour)).toEqual([3]);
    expect(plan.achievableKwh).toBeCloseTo(11, 1);
    expect(plan.shortfallKwh).toBeCloseTo(14, 1);
  });
});
