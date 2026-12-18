import { describe, expect, it } from 'vitest';
import {
  computeEnergyFlow,
  computeSolarPvKw,
  quantizeWallboxPower,
} from '../physics';
import { createStarterWorkspace } from '../starterData';
import type { ChargeMode, EvccWorkspace } from '../types';

function assertPowerConservation(workspace: EvccWorkspace) {
  const snap = computeEnergyFlow(workspace);
  const powerIn = snap.pvProductionKw + snap.gridImportKw + snap.batteryDischargeKw;
  const powerOut = snap.homeLoadKw + snap.evTotalKw + snap.batteryChargeKw + snap.gridExportKw;
  expect(Math.abs(powerIn - powerOut)).toBeLessThan(0.01);
  // Grid import and export are mutually exclusive
  expect(snap.gridImportKw === 0 || snap.gridExportKw === 0).toBe(true);
  // Battery charge and discharge are mutually exclusive
  expect(snap.batteryChargeKw === 0 || snap.batteryDischargeKw === 0).toBe(true);
  return snap;
}

describe('evcc power-flow physics & conservation law', () => {
  it('computes realistic solar PV bell curve (zero at night, peaks at solar noon, damped by clouds)', () => {
    expect(computeSolarPvKw(2.0, 0, 10.8)).toBe(0);
    expect(computeSolarPvKw(22.0, 0, 10.8)).toBe(0);

    const clearNoon = computeSolarPvKw(13.0, 0, 10.8);
    const morning = computeSolarPvKw(9.0, 0, 10.8);
    const cloudyNoon = computeSolarPvKw(13.0, 80, 10.8);

    expect(clearNoon).toBeGreaterThan(9.5);
    expect(clearNoon).toBeLessThanOrEqual(10.8);
    expect(morning).toBeGreaterThan(2.5);
    expect(morning).toBeLessThan(clearNoon);
    expect(cloudyNoon).toBeLessThan(clearNoon * 0.4);
    expect(cloudyNoon).toBeGreaterThan(1.0);
  });

  it('strictly conserves power (In === Out) across every time of day, battery level, and charge mode', () => {
    const base = createStarterWorkspace();
    const hours = [2.5, 8.5, 12.5, 16.5, 19.5];
    const batterySocs = [15, 55, 100];
    const modes: ChargeMode[] = ['off', 'pv', 'minpv', 'now'];

    for (const hourOfDay of hours) {
      for (const batterySocPct of batterySocs) {
        for (const mode of modes) {
          const ws: EvccWorkspace = {
            ...base,
            simulator: { ...base.simulator, hourOfDay, batterySocPct },
            loadpoints: base.loadpoints.map((lp, idx) =>
              idx === 0 ? { ...lp, mode } : { ...lp, mode: 'off' },
            ),
          };
          assertPowerConservation(ws);
        }
      }
    }
  });

  it('switches automatically between 1P and 3P in PV mode without importing grid power', () => {
    const base = createStarterWorkspace();
    const lp = base.loadpoints[0]!;

    // Below 1.38 kW -> waits
    expect(quantizeWallboxPower(lp, 1.1, true)).toEqual({ powerKw: 0, phases: 0, amps: 0 });
    // 2.6 kW surplus -> 1P charging
    const singlePhase = quantizeWallboxPower(lp, 2.6, true);
    expect(singlePhase.phases).toBe(1);
    expect(singlePhase.powerKw).toBeLessThanOrEqual(2.6);
    expect(singlePhase.powerKw).toBeGreaterThanOrEqual(2.4);
    // 6.8 kW surplus -> switches up to 3P charging
    const threePhase = quantizeWallboxPower(lp, 6.8, true);
    expect(threePhase.phases).toBe(3);
    expect(threePhase.powerKw).toBeLessThanOrEqual(6.8);
    expect(threePhase.powerKw).toBeGreaterThanOrEqual(6.5);

    // Full snapshot check: pure PV mode with low surplus at night draws 0 kW from grid for EV
    const nightPv: EvccWorkspace = {
      ...base,
      simulator: { ...base.simulator, hourOfDay: 2.0, batterySocPct: 15 },
      loadpoints: base.loadpoints.map((item) => ({ ...item, mode: 'pv' })),
    };
    const snap = assertPowerConservation(nightPv);
    expect(snap.evTotalKw).toBe(0);
    expect(snap.gridToEvKw).toBe(0);
  });

  it('guarantees minimum 1P 6A (1.38 kW) in Min+PV mode at night and scales up with midday PV', () => {
    const base = createStarterWorkspace();
    const singleMinPvNight: EvccWorkspace = {
      ...base,
      simulator: { ...base.simulator, hourOfDay: 3.0, batterySocPct: 15 },
      loadpoints: [
        { ...base.loadpoints[0]!, mode: 'minpv' },
        { ...base.loadpoints[1]!, mode: 'off' },
      ],
    };
    const nightSnap = assertPowerConservation(singleMinPvNight);
    expect(nightSnap.loadpoints[0]!.chargingPowerKw).toBeCloseTo(1.38, 2);
    expect(nightSnap.loadpoints[0]!.activePhases).toBe(1);
    expect(nightSnap.loadpoints[0]!.currentAmps).toBe(6);

    const singleMinPvMidday: EvccWorkspace = {
      ...singleMinPvNight,
      simulator: { ...base.simulator, hourOfDay: 13.0, cloudCoverPct: 5, homeBaseLoadKw: 1.0 },
    };
    const middaySnap = assertPowerConservation(singleMinPvMidday);
    expect(middaySnap.loadpoints[0]!.chargingPowerKw).toBeGreaterThan(7.5);
    expect(middaySnap.loadpoints[0]!.activePhases).toBe(3);
  });

  it('draws full 11.04 kW (3P 16A) in Fast mode and stops automatically when Target SoC is reached', () => {
    const base = createStarterWorkspace();
    const fastWs: EvccWorkspace = {
      ...base,
      simulator: { ...base.simulator, hourOfDay: 20.0, batterySocPct: 15 },
      loadpoints: [
        { ...base.loadpoints[0]!, mode: 'now', currentSocPct: 50, targetSocPct: 80 },
        { ...base.loadpoints[1]!, mode: 'off' },
      ],
    };
    const snap = assertPowerConservation(fastWs);
    expect(snap.loadpoints[0]!.chargingPowerKw).toBeCloseTo(11.04, 2);
    expect(snap.loadpoints[0]!.activePhases).toBe(3);
    expect(snap.loadpoints[0]!.estimatedMinutesToTarget).toBeGreaterThan(100);

    const reachedWs: EvccWorkspace = {
      ...fastWs,
      loadpoints: [
        { ...base.loadpoints[0]!, mode: 'now', currentSocPct: 80, targetSocPct: 80 },
        { ...base.loadpoints[1]!, mode: 'off' },
      ],
    };
    const reachedSnap = assertPowerConservation(reachedWs);
    expect(reachedSnap.loadpoints[0]!.chargingPowerKw).toBe(0);
    expect(reachedSnap.loadpoints[0]!.chargingActive).toBe(false);
  });

  it('routes surplus PV to home battery first and exports remaining excess to utility grid in Off mode', () => {
    const base = createStarterWorkspace();
    const exportWs: EvccWorkspace = {
      ...base,
      simulator: {
        ...base.simulator,
        hourOfDay: 13.0,
        cloudCoverPct: 0,
        homeBaseLoadKw: 1.0,
        batterySocPct: 70,
      },
      loadpoints: base.loadpoints.map((lp) => ({ ...lp, mode: 'off' })),
    };
    const snap = assertPowerConservation(exportWs);
    expect(snap.evTotalKw).toBe(0);
    expect(snap.batteryChargeKw).toBeCloseTo(5.0, 2);
    expect(snap.gridExportKw).toBeGreaterThan(3.5);
    expect(snap.gridImportKw).toBe(0);
  });
});
