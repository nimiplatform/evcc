import { computeSessionMetrics } from './analytics';
import { buildHourlyForecast } from './optimizer';
import type { ChargingSession, EvccWorkspace, LoadpointState, SimulatorInputs } from './types';

export interface SimulatorScenarioPreset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly patch: Partial<SimulatorInputs>;
}

export const SIMULATOR_PRESETS: readonly SimulatorScenarioPreset[] = [
  {
    id: 'sunny-midday',
    label: 'Sunny Midday Surplus',
    description: '12:30 · 12% clouds · Strong 3-phase solar surplus',
    patch: { hourOfDay: 12.5, cloudCoverPct: 12, homeBaseLoadKw: 1.3, batterySocPct: 72 },
  },
  {
    id: 'partly-cloudy',
    label: 'Cloudy Afternoon',
    description: '15:30 · 62% clouds · 1-phase PV & battery assist',
    patch: { hourOfDay: 15.5, cloudCoverPct: 62, homeBaseLoadKw: 1.9, batterySocPct: 58 },
  },
  {
    id: 'evening-peak',
    label: 'Evening Peak',
    description: '19:00 · Sunset · Home battery discharging to avoid €0.42 peak',
    patch: { hourOfDay: 19.0, cloudCoverPct: 25, homeBaseLoadKw: 2.8, batterySocPct: 48 },
  },
  {
    id: 'wind-night',
    label: 'Cheap Wind Night',
    description: '03:00 · €0.09/kWh off-peak grid window',
    patch: { hourOfDay: 3.0, cloudCoverPct: 30, homeBaseLoadKw: 0.55, batterySocPct: 24 },
  },
];

function makeStarterSession(input: {
  readonly id: string;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly loadpointTitle: string;
  readonly vehicleName: string;
  readonly mode: ChargingSession['mode'];
  readonly energyKwh: number;
  readonly solarSharePct: number;
  readonly gridPricePerKwh: number;
  readonly publicFastRate: number;
  readonly gridCo2GPerKwh: number;
  readonly odometerKm: number;
  readonly notes: string;
}): ChargingSession {
  const metrics = computeSessionMetrics(input);
  return {
    id: input.id,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    loadpointTitle: input.loadpointTitle,
    vehicleName: input.vehicleName,
    mode: input.mode,
    energyKwh: input.energyKwh,
    solarSharePct: input.solarSharePct,
    gridPricePerKwh: input.gridPricePerKwh,
    gridCost: metrics.gridCost,
    publicFastRate: input.publicFastRate,
    publicSavings: metrics.publicSavings,
    co2AvoidedKg: metrics.co2AvoidedKg,
    odometerKm: input.odometerKm,
    notes: input.notes,
  };
}

export function createStarterWorkspace(): EvccWorkspace {
  const publicFastRate = 0.54;
  const gridCo2GPerKwh = 285;

  const loadpoints: readonly LoadpointState[] = [
    {
      id: 'lp-carport',
      title: 'Carport Wallbox',
      vehicleName: 'Polestar 2 Long Range',
      batteryCapacityKwh: 78,
      currentSocPct: 48,
      targetSocPct: 80,
      mode: 'pv',
      connected: true,
      minCurrentA: 6,
      maxCurrentA: 16,
      phasesConfigured: 'auto',
      departureTime: '07:30',
      departureEnabled: true,
      maxGridPrice: 0.16,
      sessionAddedKwh: 14.2,
      sessionSolarPct: 88,
    },
    {
      id: 'lp-garage',
      title: 'Garage Wallbox',
      vehicleName: 'VW ID.4 Pro',
      batteryCapacityKwh: 77,
      currentSocPct: 62,
      targetSocPct: 80,
      mode: 'minpv',
      connected: true,
      minCurrentA: 6,
      maxCurrentA: 16,
      phasesConfigured: 'auto',
      departureTime: '08:00',
      departureEnabled: false,
      maxGridPrice: 0.15,
      sessionAddedKwh: 6.8,
      sessionSolarPct: 71,
    },
  ];

  const sessions: readonly ChargingSession[] = [
    makeStarterSession({
      id: 'sess-001',
      startedAt: '2026-04-17T10:15:00',
      endedAt: '2026-04-17T15:40:00',
      loadpointTitle: 'Carport Wallbox',
      vehicleName: 'Polestar 2 Long Range',
      mode: 'pv',
      energyKwh: 31.4,
      solarSharePct: 96,
      gridPricePerKwh: 0.14,
      publicFastRate,
      gridCo2GPerKwh,
      odometerKm: 28410,
      notes: 'Clear spring midday 3P solar surplus',
    }),
    makeStarterSession({
      id: 'sess-002',
      startedAt: '2026-04-16T01:00:00',
      endedAt: '2026-04-16T04:50:00',
      loadpointTitle: 'Garage Wallbox',
      vehicleName: 'VW ID.4 Pro',
      mode: 'minpv',
      energyKwh: 26.8,
      solarSharePct: 0,
      gridPricePerKwh: 0.10,
      publicFastRate,
      gridCo2GPerKwh: 195,
      odometerKm: 19320,
      notes: 'Dynamic off-peak wind tariff window',
    }),
    makeStarterSession({
      id: 'sess-003',
      startedAt: '2026-04-14T11:05:00',
      endedAt: '2026-04-14T16:10:00',
      loadpointTitle: 'Garage Wallbox',
      vehicleName: 'VW ID.4 Pro',
      mode: 'pv',
      energyKwh: 24.5,
      solarSharePct: 92,
      gridPricePerKwh: 0.15,
      publicFastRate,
      gridCo2GPerKwh,
      odometerKm: 19145,
      notes: '1P/3P auto-switch solar follow',
    }),
    makeStarterSession({
      id: 'sess-004',
      startedAt: '2026-04-12T09:40:00',
      endedAt: '2026-04-12T15:25:00',
      loadpointTitle: 'Carport Wallbox',
      vehicleName: 'Polestar 2 Long Range',
      mode: 'pv',
      energyKwh: 38.2,
      solarSharePct: 89,
      gridPricePerKwh: 0.15,
      publicFastRate,
      gridCo2GPerKwh,
      odometerKm: 28120,
      notes: 'Weekend top-up to 90% before highway trip',
    }),
    makeStarterSession({
      id: 'sess-005',
      startedAt: '2026-04-10T18:10:00',
      endedAt: '2026-04-10T20:20:00',
      loadpointTitle: 'Carport Wallbox',
      vehicleName: 'Polestar 2 Long Range',
      mode: 'now',
      energyKwh: 21.6,
      solarSharePct: 12,
      gridPricePerKwh: 0.36,
      publicFastRate,
      gridCo2GPerKwh: 390,
      odometerKm: 27840,
      notes: 'Urgent fast charge ahead of evening airport run',
    }),
    makeStarterSession({
      id: 'sess-006',
      startedAt: '2026-04-08T11:30:00',
      endedAt: '2026-04-08T16:00:00',
      loadpointTitle: 'Garage Wallbox',
      vehicleName: 'VW ID.4 Pro',
      mode: 'minpv',
      energyKwh: 19.4,
      solarSharePct: 74,
      gridPricePerKwh: 0.16,
      publicFastRate,
      gridCo2GPerKwh: 210,
      odometerKm: 18890,
      notes: 'Partly cloudy afternoon Min+PV commute refill',
    }),
    makeStarterSession({
      id: 'sess-007',
      startedAt: '2026-04-05T02:00:00',
      endedAt: '2026-04-05T05:30:00',
      loadpointTitle: 'Carport Wallbox',
      vehicleName: 'Polestar 2 Long Range',
      mode: 'minpv',
      energyKwh: 34.0,
      solarSharePct: 0,
      gridPricePerKwh: 0.11,
      publicFastRate,
      gridCo2GPerKwh: 190,
      odometerKm: 27510,
      notes: 'Scheduled cheap night tariff target charge',
    }),
    makeStarterSession({
      id: 'sess-008',
      startedAt: '2026-04-02T10:00:00',
      endedAt: '2026-04-02T14:50:00',
      loadpointTitle: 'Carport Wallbox',
      vehicleName: 'Polestar 2 Long Range',
      mode: 'pv',
      energyKwh: 29.5,
      solarSharePct: 98,
      gridPricePerKwh: 0.13,
      publicFastRate,
      gridCo2GPerKwh: 170,
      odometerKm: 27190,
      notes: 'Pure rooftop solar surplus charge',
    }),
  ];

  return {
    version: 1,
    siteTitle: 'Home Solar HEMS · 10.8 kWp',
    theme: 'dark',
    currency: 'EUR',
    tariffPreset: 'dynamic',
    publicFastRate,
    gridCo2GPerKwh,
    simulator: {
      hourOfDay: 12.5,
      cloudCoverPct: 12,
      homeBaseLoadKw: 1.3,
      batterySocPct: 72,
      batteryCapacityKwh: 13.5,
      batteryReserveSocPct: 15,
      pvPeakKw: 10.8,
      feedInTariff: 0.08,
    },
    loadpoints,
    activeLoadpointId: loadpoints[0]!.id,
    hourlyForecast: buildHourlyForecast('dynamic', 10.8, 12),
    sessions,
    lastAiPlan: null,
    lastAiAudit: null,
  };
}
