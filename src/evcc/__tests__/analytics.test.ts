import { describe, expect, it } from 'vitest';
import {
  computeSessionMetrics,
  exportSessionsCsv,
  exportWorkspaceJson,
  parseWorkspaceJson,
  summarizeChargingSessions,
} from '../analytics';
import { createStarterWorkspace } from '../starterData';

describe('evcc charging sessions analytics, CO2 savings & export/restore', () => {
  it('computes exact grid cost, public fast-charger savings, and CO2 avoided', () => {
    const pureSolar = computeSessionMetrics({
      energyKwh: 30,
      solarSharePct: 100,
      gridPricePerKwh: 0.28,
      publicFastRate: 0.54,
      gridCo2GPerKwh: 300,
    });
    expect(pureSolar.gridCost).toBe(0);
    expect(pureSolar.publicSavings).toBeCloseTo(16.2, 2);
    // 30 kWh / 0.18 kWh/km = 166.67 km * 0.155 kg/km = 25.83 kg - 0.6 kg lifecycle PV = 25.23 kg
    expect(pureSolar.co2AvoidedKg).toBeCloseTo(25.23, 1);

    const mixedGrid = computeSessionMetrics({
      energyKwh: 20,
      solarSharePct: 50,
      gridPricePerKwh: 0.12,
      publicFastRate: 0.54,
      gridCo2GPerKwh: 200,
    });
    // 10 kWh grid * 0.12 = 1.20
    expect(mixedGrid.gridCost).toBeCloseTo(1.2, 2);
    expect(mixedGrid.publicSavings).toBeCloseTo(9.6, 2);
    expect(mixedGrid.co2AvoidedKg).toBeGreaterThan(14);
  });

  it('aggregates starter sessions into weighted solar share, total kWh, cost, and savings', () => {
    const ws = createStarterWorkspace();
    const summary = summarizeChargingSessions(ws.sessions);

    expect(summary.sessionCount).toBe(8);
    expect(summary.totalEnergyKwh).toBeGreaterThan(200);
    expect(summary.weightedSolarSharePct).toBeGreaterThan(50);
    expect(summary.weightedSolarSharePct).toBeLessThan(90);
    expect(summary.totalPublicSavings).toBeGreaterThan(80);
    expect(summary.totalCo2AvoidedKg).toBeGreaterThan(120);
  });

  it('exports RFC-4180 CSV and validates JSON backup/restore roundtrip', () => {
    const ws = createStarterWorkspace();
    const csv = exportSessionsCsv(ws.sessions);
    const lines = csv.split('\r\n');
    expect(lines).toHaveLength(ws.sessions.length + 1);
    expect(lines[0]).toContain('Energy (kWh),Solar Share (%)');
    expect(csv).toContain('Polestar 2 Long Range');
    expect(csv).toContain('VW ID.4 Pro');

    const json = exportWorkspaceJson(ws);
    const restored = parseWorkspaceJson(json);
    expect(restored).not.toBeNull();
    expect(restored?.sessions).toHaveLength(ws.sessions.length);
    expect(restored?.loadpoints).toHaveLength(2);

    expect(parseWorkspaceJson('{bad json')).toBeNull();
    expect(parseWorkspaceJson('{"version":99}')).toBeNull();
  });
});
