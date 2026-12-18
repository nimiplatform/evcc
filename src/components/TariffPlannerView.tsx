import { useMemo, useState } from 'react';
import {
  Check,
  Clock3,
  Leaf,
  PiggyBank,
  Sparkles,
  Sun,
  Zap,
} from 'lucide-react';
import {
  formatMoney,
  getCurrencySymbol,
  parseClockToHour,
  solveOptimalChargingPlan,
} from '../evcc/optimizer';
import { getLoadpointElectricalLimits, roundTo } from '../evcc/physics';
import type {
  CurrencyCode,
  HourlyForecastPoint,
  LoadpointState,
  TariffPresetId,
} from '../evcc/types';

interface TariffPlannerViewProps {
  readonly forecast: readonly HourlyForecastPoint[];
  readonly tariffPreset: TariffPresetId;
  readonly loadpoints: readonly LoadpointState[];
  readonly activeLoadpointId: string;
  readonly currentHour: number;
  readonly currency: CurrencyCode;
  readonly publicFastRate: number;
  readonly onSelectLoadpoint: (id: string) => void;
  readonly onSelectTariffPreset: (preset: TariffPresetId) => void;
  readonly onUpdateHourPrice: (hour: number, price: number) => void;
  readonly onApplyPlannerToLoadpoint: (
    loadpointId: string,
    patch: Partial<LoadpointState>,
  ) => void;
}

const TARIFF_PRESETS: readonly { readonly id: TariffPresetId; readonly label: string }[] = [
  { id: 'dynamic', label: 'Dynamic Day-Ahead' },
  { id: 'tou', label: 'Time-of-Use Night' },
  { id: 'flat', label: 'Flat Tariff' },
];

export function TariffPlannerView({
  forecast,
  tariffPreset,
  loadpoints,
  activeLoadpointId,
  currentHour,
  currency,
  publicFastRate,
  onSelectLoadpoint,
  onSelectTariffPreset,
  onUpdateHourPrice,
  onApplyPlannerToLoadpoint,
}: TariffPlannerViewProps) {
  const activeLp =
    loadpoints.find((lp) => lp.id === activeLoadpointId) ?? loadpoints[0]!;
  const [selectedHour, setSelectedHour] = useState<number>(3);
  const [targetSoc, setTargetSoc] = useState<number>(activeLp.targetSocPct);
  const [departureClock, setDepartureClock] = useState<string>(activeLp.departureTime);
  const [maxPriceCap, setMaxPriceCap] = useState<number>(activeLp.maxGridPrice);
  const [capEnabled, setCapEnabled] = useState<boolean>(true);
  const [appliedFlash, setAppliedFlash] = useState<boolean>(false);

  // Sync local controls when switching loadpoint
  const [lastLpId, setLastLpId] = useState<string>(activeLp.id);
  if (lastLpId !== activeLp.id) {
    setLastLpId(activeLp.id);
    setTargetSoc(activeLp.targetSocPct);
    setDepartureClock(activeLp.departureTime);
    setMaxPriceCap(activeLp.maxGridPrice);
  }

  const neededKwh = useMemo(() => {
    const deltaPct = Math.max(0, targetSoc - activeLp.currentSocPct);
    return roundTo((deltaPct / 100) * activeLp.batteryCapacityKwh, 1);
  }, [targetSoc, activeLp.currentSocPct, activeLp.batteryCapacityKwh]);

  const limits = useMemo(() => getLoadpointElectricalLimits(activeLp), [activeLp]);

  const plan = useMemo(
    () =>
      solveOptimalChargingPlan({
        forecast,
        neededKwh,
        maxChargeKw: limits.maxChargeKw,
        currentHour: Math.floor(currentHour),
        departureHour: parseClockToHour(departureClock, 7),
        maxGridPrice: capEnabled ? maxPriceCap : null,
        publicFastRate,
      }),
    [
      forecast,
      neededKwh,
      limits.maxChargeKw,
      currentHour,
      departureClock,
      capEnabled,
      maxPriceCap,
      publicFastRate,
    ],
  );

  const slotByHour = useMemo(
    () => new Map(plan.slots.map((slot) => [slot.hour, slot])),
    [plan.slots],
  );

  const selectedPoint = forecast.find((pt) => pt.hour === selectedHour) ?? forecast[0]!;
  const selectedSlot = slotByHour.get(selectedHour);
  const sym = getCurrencySymbol(currency);

  // SVG chart scaling
  const chartWidth = 820;
  const chartHeight = 270;
  const padLeft = 46;
  const padRight = 46;
  const padTop = 24;
  const padBottom = 34;
  const plotW = chartWidth - padLeft - padRight;
  const plotH = chartHeight - padTop - padBottom;
  const barStep = plotW / 24;
  const maxPrice = Math.max(0.45, ...forecast.map((f) => f.gridPrice));
  const maxSolar = Math.max(10, ...forecast.map((f) => f.solarKw));

  const priceY = (p: number) => padTop + plotH - (p / maxPrice) * plotH;
  const solarY = (kw: number) => padTop + plotH - (kw / maxSolar) * plotH;
  const hourX = (h: number) => padLeft + h * barStep + barStep / 2;

  const solarLinePath = forecast
    .map((pt, i) => `${i === 0 ? 'M' : 'L'} ${hourX(pt.hour).toFixed(1)} ${solarY(pt.solarKw).toFixed(1)}`)
    .join(' ');
  const solarAreaPath = `${solarLinePath} L ${hourX(23).toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${hourX(0).toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`;

  const handleApply = () => {
    const recommendedMode =
      plan.weightedSolarSharePct >= 75
        ? 'pv'
        : plan.achievableKwh > 0
          ? 'minpv'
          : activeLp.mode;
    onApplyPlannerToLoadpoint(activeLp.id, {
      targetSocPct: targetSoc,
      departureTime: departureClock,
      maxGridPrice: maxPriceCap,
      departureEnabled: true,
      mode: recommendedMode,
    });
    setAppliedFlash(true);
    window.setTimeout(() => setAppliedFlash(false), 2600);
  };

  return (
    <div className="space-y-6">
      {/* Header + Tariff Preset Controls */}
      <section className="evcc-card p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-bold uppercase tracking-wider sm:text-lg">
              24-Hour Dynamic Tariff &amp; Solar Forecast Optimizer
            </h1>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--evcc-muted)' }}>
              Exact lowest-cost charge-window solver balancing rooftop PV surplus against hourly grid tariffs
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 rounded-xl p-1 evcc-subcard">
            {TARIFF_PRESETS.map((preset) => {
              const active = tariffPreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onSelectTariffPreset(preset.id)}
                  className="cursor-pointer rounded-lg px-2.5 py-1 text-xs font-bold transition-all"
                  style={
                    active
                      ? { backgroundColor: 'var(--evcc-primary)', color: 'var(--evcc-primary-fg)' }
                      : { color: 'var(--evcc-muted)' }
                  }
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Interactive 24-Hour SVG Forecast Chart */}
        <div className="evcc-subcard overflow-x-auto p-3 sm:p-4">
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="h-auto min-w-[640px] w-full select-none"
            role="img"
            aria-label="24-hour dynamic grid tariff and solar PV forecast chart with highlighted optimal charging slots"
          >
            <defs>
              <linearGradient id="evccSolarArea" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--evcc-dark-green)" stopOpacity="0.34" />
                <stop offset="100%" stopColor="var(--evcc-dark-green)" stopOpacity="0.02" />
              </linearGradient>
            </defs>

            {/* Horizontal Grid Lines */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const y = padTop + plotH * (1 - frac);
              const priceLabel = (maxPrice * frac).toFixed(2);
              const solarLabel = (maxSolar * frac).toFixed(0);
              return (
                <g key={frac}>
                  <line
                    x1={padLeft}
                    y1={y}
                    x2={chartWidth - padRight}
                    y2={y}
                    stroke="var(--evcc-border)"
                    strokeDasharray="3 4"
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 4}
                    textAnchor="end"
                    fill="var(--evcc-muted)"
                    fontSize="10"
                    fontWeight="600"
                  >
                    {sym}
                    {priceLabel}
                  </text>
                  <text
                    x={chartWidth - padRight + 6}
                    y={y + 4}
                    textAnchor="start"
                    fill="var(--evcc-primary)"
                    fontSize="10"
                    fontWeight="600"
                  >
                    {solarLabel} kW
                  </text>
                </g>
              );
            })}

            {/* Optimal Charging Slot Background Columns */}
            {forecast.map((pt) => {
              const slot = slotByHour.get(pt.hour);
              if (!slot) return null;
              return (
                <rect
                  key={`opt-${pt.hour}`}
                  x={padLeft + pt.hour * barStep + 1}
                  y={padTop}
                  width={barStep - 2}
                  height={plotH}
                  rx="4"
                  fill="var(--evcc-primary)"
                  fillOpacity="0.16"
                  stroke="var(--evcc-primary)"
                  strokeOpacity="0.45"
                  strokeWidth="1"
                />
              );
            })}

            {/* Solar PV Area & Curve */}
            <path d={solarAreaPath} fill="url(#evccSolarArea)" />
            <path
              d={solarLinePath}
              fill="none"
              stroke="var(--evcc-dark-green)"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />

            {/* Dynamic Grid Price Bars */}
            {forecast.map((pt) => {
              const y = priceY(pt.gridPrice);
              const h = Math.max(3, padTop + plotH - y);
              const isSelected = pt.hour === selectedHour;
              const isOptimal = slotByHour.has(pt.hour);
              const barColor =
                pt.gridPrice <= 0.15
                  ? 'var(--evcc-co2)'
                  : pt.gridPrice >= 0.32
                    ? 'var(--evcc-red)'
                    : 'var(--evcc-orange)';

              return (
                <g
                  key={pt.hour}
                  className="cursor-pointer"
                  onClick={() => setSelectedHour(pt.hour)}
                >
                  <rect
                    x={padLeft + pt.hour * barStep + 5}
                    y={y}
                    width={Math.max(8, barStep - 10)}
                    height={h}
                    rx="3"
                    fill={barColor}
                    fillOpacity={isSelected ? 1 : isOptimal ? 0.88 : 0.6}
                    stroke={isSelected ? 'var(--evcc-text)' : 'none'}
                    strokeWidth={isSelected ? 1.5 : 0}
                  />
                  {isOptimal && (
                    <circle
                      cx={hourX(pt.hour)}
                      cy={padTop + 10}
                      r="4"
                      fill="var(--evcc-primary)"
                    />
                  )}
                  {pt.hour % 2 === 0 && (
                    <text
                      x={hourX(pt.hour)}
                      y={chartHeight - 10}
                      textAnchor="middle"
                      fill={isSelected ? 'var(--evcc-text)' : 'var(--evcc-muted)'}
                      fontSize="10"
                      fontWeight={isSelected ? '800' : '600'}
                    >
                      {String(pt.hour).padStart(2, '0')}h
                    </text>
                  )}
                </g>
              );
            })}

            {/* Price Cap Dashed Line */}
            {capEnabled && maxPriceCap <= maxPrice && (
              <g>
                <line
                  x1={padLeft}
                  y1={priceY(maxPriceCap)}
                  x2={chartWidth - padRight}
                  y2={priceY(maxPriceCap)}
                  stroke="var(--evcc-yellow)"
                  strokeWidth="1.5"
                  strokeDasharray="5 4"
                />
                <text
                  x={padLeft + 6}
                  y={priceY(maxPriceCap) - 5}
                  fill="var(--evcc-export-text)"
                  fontSize="10"
                  fontWeight="700"
                >
                  Max Cap {formatMoney(maxPriceCap, currency)}/kWh
                </text>
              </g>
            )}
          </svg>

          {/* Legend & Selected Hour Inspector */}
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t pt-3 text-xs"
            style={{ borderColor: 'var(--evcc-border)' }}
          >
            <div className="flex flex-wrap items-center gap-4">
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: 'var(--evcc-primary)' }} />
                <span>Optimal Charge Slot</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: 'var(--evcc-co2)' }} />
                <span>Cheap Off-Peak</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: 'var(--evcc-orange)' }} />
                <span>Mid Tariff</span>
              </span>
              <span className="flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: 'var(--evcc-red)' }} />
                <span>Peak Tariff</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-3 tabular-nums">
              <strong>{selectedPoint.label}</strong>
              <span style={{ color: 'var(--evcc-primary)' }}>
                PV {selectedPoint.solarKw.toFixed(1)} kW
              </span>
              <label className="flex items-center gap-1">
                <span style={{ color: 'var(--evcc-muted)' }}>Rate:</span>
                <input
                  type="number"
                  min={0.04}
                  max={0.95}
                  step={0.01}
                  value={selectedPoint.gridPrice}
                  onChange={(e) => {
                    const next = Number.parseFloat(e.target.value);
                    if (Number.isFinite(next) && next >= 0.01) {
                      onUpdateHourPrice(selectedPoint.hour, Math.round(next * 100) / 100);
                    }
                  }}
                  className="w-16 rounded border bg-transparent px-1.5 py-0.5 text-right font-bold"
                  style={{ borderColor: 'var(--evcc-border)' }}
                />
                <span>{sym}/kWh</span>
              </label>
              {selectedSlot && (
                <span
                  className="rounded-md px-2 py-0.5 font-bold"
                  style={{
                    backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 18%, transparent)',
                    color: 'var(--evcc-primary)',
                  }}
                >
                  Planned {selectedSlot.evTotalKw.toFixed(1)} kW ({selectedSlot.solarSharePct}% PV)
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Optimizer Parameters + KPI Summary */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Controls */}
        <section className="evcc-card space-y-4 p-5 lg:col-span-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold uppercase tracking-wider">
              Charge Target Constraints
            </h2>
            <select
              aria-label="Select vehicle loadpoint for planner"
              value={activeLp.id}
              onChange={(e) => onSelectLoadpoint(e.target.value)}
              className="evcc-subcard px-2.5 py-1 text-xs font-bold"
            >
              {loadpoints.map((lp) => (
                <option key={lp.id} value={lp.id} className="text-black">
                  {lp.vehicleName}
                </option>
              ))}
            </select>
          </div>

          <label className="evcc-subcard block p-3">
            <div className="mb-1.5 flex items-center justify-between text-xs font-semibold">
              <span style={{ color: 'var(--evcc-muted)' }}>
                Target SoC (Current {activeLp.currentSocPct}%)
              </span>
              <span className="font-bold tabular-nums" style={{ color: 'var(--evcc-primary)' }}>
                {targetSoc}% (+{neededKwh.toFixed(1)} kWh)
              </span>
            </div>
            <input
              type="range"
              min={50}
              max={100}
              step={5}
              value={targetSoc}
              onChange={(e) => setTargetSoc(Number(e.target.value))}
              className="evcc-range w-full"
            />
          </label>

          <div className="grid grid-cols-2 gap-3">
            <label className="evcc-subcard block p-3">
              <div className="flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--evcc-muted)' }}>
                <Clock3 className="h-3.5 w-3.5" />
                <span>Departure Time</span>
              </div>
              <input
                type="time"
                value={departureClock}
                onChange={(e) => setDepartureClock(e.target.value || '07:30')}
                className="mt-1.5 w-full rounded-lg border bg-transparent px-2 py-1 text-sm font-bold tabular-nums"
                style={{ borderColor: 'var(--evcc-border)' }}
              />
            </label>

            <div className="evcc-subcard p-3">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span style={{ color: 'var(--evcc-muted)' }}>Grid Price Cap</span>
                <input
                  type="checkbox"
                  checked={capEnabled}
                  onChange={(e) => setCapEnabled(e.target.checked)}
                  aria-label="Enable max grid price cap"
                />
              </div>
              <div className="mt-1.5 flex items-center gap-1">
                <input
                  type="number"
                  min={0.05}
                  max={0.8}
                  step={0.01}
                  disabled={!capEnabled}
                  value={maxPriceCap}
                  onChange={(e) => {
                    const val = Number.parseFloat(e.target.value);
                    if (Number.isFinite(val) && val > 0) setMaxPriceCap(val);
                  }}
                  className="w-full rounded-lg border bg-transparent px-2 py-1 text-sm font-bold tabular-nums disabled:opacity-40"
                  style={{ borderColor: 'var(--evcc-border)' }}
                />
                <span className="text-xs" style={{ color: 'var(--evcc-muted)' }}>
                  {sym}/kWh
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleApply}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-bold transition-all hover:brightness-105"
            style={{
              backgroundColor: 'var(--evcc-primary)',
              color: 'var(--evcc-primary-fg)',
            }}
          >
            {appliedFlash ? (
              <>
                <Check className="h-4 w-4" />
                <span>Applied to {activeLp.title}</span>
              </>
            ) : (
              <>
                <Sparkles className="h-4 w-4" />
                <span>Apply Target &amp; Cap to Loadpoint</span>
              </>
            )}
          </button>
        </section>

        {/* Solved Schedule KPIs + Slot Table */}
        <section className="evcc-card space-y-4 p-5 lg:col-span-7">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="evcc-subcard p-3">
              <div className="flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--evcc-muted)' }}>
                <Zap className="h-3.5 w-3.5" style={{ color: 'var(--evcc-primary)' }} />
                <span>Plan Cost</span>
              </div>
              <div className="mt-1 text-lg font-extrabold tabular-nums">
                {formatMoney(plan.totalCost, currency)}
              </div>
              <div className="text-[11px] tabular-nums" style={{ color: 'var(--evcc-muted)' }}>
                Avg {formatMoney(plan.averagePricePerKwh, currency, 3)}/kWh
              </div>
            </div>

            <div className="evcc-subcard p-3">
              <div className="flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--evcc-muted)' }}>
                <PiggyBank className="h-3.5 w-3.5" style={{ color: 'var(--evcc-primary)' }} />
                <span>Peak Savings</span>
              </div>
              <div
                className="mt-1 text-lg font-extrabold tabular-nums"
                style={{ color: 'var(--evcc-primary)' }}
              >
                {formatMoney(plan.estimatedSavings, currency)}
              </div>
              <div className="text-[11px] tabular-nums" style={{ color: 'var(--evcc-muted)' }}>
                vs {formatMoney(plan.baselineFastCost, currency)} peak
              </div>
            </div>

            <div className="evcc-subcard p-3">
              <div className="flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--evcc-muted)' }}>
                <Sun className="h-3.5 w-3.5" style={{ color: 'var(--evcc-primary)' }} />
                <span>Solar Share</span>
              </div>
              <div className="mt-1 text-lg font-extrabold tabular-nums">
                {plan.weightedSolarSharePct}%
              </div>
              <div className="text-[11px] tabular-nums" style={{ color: 'var(--evcc-muted)' }}>
                {plan.achievableKwh.toFixed(1)} / {plan.neededKwh.toFixed(1)} kWh
              </div>
            </div>

            <div className="evcc-subcard p-3">
              <div className="flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--evcc-muted)' }}>
                <Leaf className="h-3.5 w-3.5" style={{ color: 'var(--evcc-co2)' }} />
                <span>CO₂ Avoided</span>
              </div>
              <div
                className="mt-1 text-lg font-extrabold tabular-nums"
                style={{ color: 'var(--evcc-co2)' }}
              >
                {plan.co2AvoidedKg.toFixed(1)} kg
              </div>
              <div className="text-[11px] tabular-nums" style={{ color: 'var(--evcc-muted)' }}>
                {plan.slots.length} optimal slots
              </div>
            </div>
          </div>

          {plan.shortfallKwh > 0.2 && (
            <div
              className="rounded-xl px-3.5 py-2 text-xs font-semibold"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--evcc-orange) 15%, transparent)',
                border: '1px solid color-mix(in srgb, var(--evcc-orange) 40%, transparent)',
                color: 'var(--evcc-orange)',
              }}
            >
              Price cap of {formatMoney(maxPriceCap, currency)}/kWh leaves a{' '}
              {plan.shortfallKwh.toFixed(1)} kWh shortfall before {departureClock}. Raise the cap or extend departure time to hit {targetSoc}% SoC.
            </div>
          )}

          {/* Optimal Slots Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b" style={{ borderColor: 'var(--evcc-border)', color: 'var(--evcc-muted)' }}>
                  <th className="py-2 pr-3 font-semibold">Slot</th>
                  <th className="py-2 pr-3 font-semibold">Source</th>
                  <th className="py-2 pr-3 text-right font-semibold">Charge</th>
                  <th className="py-2 pr-3 text-right font-semibold">Solar %</th>
                  <th className="py-2 pr-3 text-right font-semibold">Grid Rate</th>
                  <th className="py-2 text-right font-semibold">Slot Cost</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums" style={{ borderColor: 'var(--evcc-border)' }}>
                {plan.slots.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 text-center" style={{ color: 'var(--evcc-muted)' }}>
                      Battery is already at or above Target SoC — no charging slots needed.
                    </td>
                  </tr>
                ) : (
                  plan.slots.map((slot) => (
                    <tr key={slot.hour}>
                      <td className="py-2 pr-3 font-bold">{slot.label}</td>
                      <td className="py-2 pr-3">
                        <span
                          className="rounded-md px-2 py-0.5 text-[11px] font-bold uppercase"
                          style={{
                            backgroundColor:
                              slot.source === 'solar'
                                ? 'color-mix(in srgb, var(--evcc-primary) 18%, transparent)'
                                : slot.source === 'mixed'
                                  ? 'color-mix(in srgb, var(--evcc-co2) 18%, transparent)'
                                  : 'color-mix(in srgb, var(--evcc-orange) 18%, transparent)',
                            color:
                              slot.source === 'solar'
                                ? 'var(--evcc-primary)'
                                : slot.source === 'mixed'
                                  ? 'var(--evcc-co2)'
                                  : 'var(--evcc-orange)',
                          }}
                        >
                          {slot.source}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right font-semibold">
                        {slot.evTotalKw.toFixed(1)} kWh
                      </td>
                      <td className="py-2 pr-3 text-right" style={{ color: 'var(--evcc-primary)' }}>
                        {slot.solarSharePct}%
                      </td>
                      <td className="py-2 pr-3 text-right">
                        {formatMoney(slot.gridPrice, currency)}
                      </td>
                      <td className="py-2 text-right font-bold">
                        {formatMoney(slot.cost, currency)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
