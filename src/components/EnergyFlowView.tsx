import type { CSSProperties } from 'react';
import {
  BatteryCharging,
  Car,
  CheckCircle2,
  Clock,
  Cloud,
  Home,
  Plug,
  PlusCircle,
  Sliders,
  Sun,
  Zap,
} from 'lucide-react';
import { formatMoney } from '../evcc/optimizer';
import {
  formatDurationMinutes,
  formatHourToClock,
  getChargeModeLabel,
  getLoadpointElectricalLimits,
} from '../evcc/physics';
import { SIMULATOR_PRESETS } from '../evcc/starterData';
import type {
  ChargeMode,
  CurrencyCode,
  EnergyFlowSnapshot,
  LoadpointState,
  PhaseConfig,
  SimulatorInputs,
} from '../evcc/types';

interface EnergyFlowViewProps {
  readonly simulator: SimulatorInputs;
  readonly flow: EnergyFlowSnapshot;
  readonly loadpoints: readonly LoadpointState[];
  readonly activeLoadpointId: string;
  readonly currency: CurrencyCode;
  readonly onUpdateSimulator: (patch: Partial<SimulatorInputs>) => void;
  readonly onSelectLoadpoint: (id: string) => void;
  readonly onUpdateLoadpoint: (id: string, patch: Partial<LoadpointState>) => void;
  readonly onLogQuickSession: (loadpointId: string) => void;
  readonly sessionLoggedBanner: string | null;
}

const MODES: readonly { readonly id: ChargeMode; readonly label: string }[] = [
  { id: 'off', label: 'Off' },
  { id: 'pv', label: 'PV' },
  { id: 'minpv', label: 'Min+PV' },
  { id: 'now', label: 'Fast' },
];

function flowDurationStyle(kw: number): CSSProperties {
  const clamped = Math.max(0.3, Math.min(12, Math.abs(kw)));
  const seconds = Math.max(0.45, 2.6 - clamped * 0.18);
  return { '--flow-duration': `${seconds.toFixed(2)}s` } as CSSProperties;
}

function strokeWidthForKw(kw: number): number {
  const abs = Math.abs(kw);
  if (abs < 0.05) return 2;
  return Math.min(7, 2.5 + abs * 0.42);
}

export function EnergyFlowView({
  simulator,
  flow,
  loadpoints,
  activeLoadpointId,
  currency,
  onUpdateSimulator,
  onSelectLoadpoint,
  onUpdateLoadpoint,
  onLogQuickSession,
  sessionLoggedBanner,
}: EnergyFlowViewProps) {
  const powerResultById = new Map(flow.loadpoints.map((r) => [r.loadpointId, r]));

  // Horizontal evcc Energyflow bar proportions
  const totalInKw = Math.max(0.01, flow.pvProductionKw + flow.batteryDischargeKw + flow.gridImportKw);
  const barPvPct = Math.round((flow.pvToHomeKw + flow.pvToEvKw) / totalInKw * 100);
  const barBatOutPct = Math.round((flow.batteryDischargeKw / totalInKw) * 100);
  const barGridInPct = Math.round((flow.gridImportKw / totalInKw) * 100);
  const barBatInPct = Math.round((flow.batteryChargeKw / totalInKw) * 100);
  const barExportPct = Math.max(0, 100 - barPvPct - barBatOutPct - barGridInPct - barBatInPct);

  const totalPowerIn = flow.pvProductionKw + flow.gridImportKw + flow.batteryDischargeKw;
  const totalPowerOut = flow.homeLoadKw + flow.evTotalKw + flow.batteryChargeKw + flow.gridExportKw;

  return (
    <div className="space-y-6">
      {/* Hero: Live Home Energy Flow Diagram + Stacked evcc Bar */}
      <section className="evcc-card p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-bold uppercase tracking-wider sm:text-lg">
              Live Home Energy Flow
            </h1>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--evcc-muted)' }}>
              Real-time power routing · Clock {formatHourToClock(simulator.hourOfDay)} · Tariff{' '}
              <span className="font-semibold tabular-nums" style={{ color: 'var(--evcc-orange)' }}>
                {formatMoney(flow.currentTariffPrice, currency)}/kWh
              </span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold tabular-nums">
            <span
              className="rounded-full px-3 py-1"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 14%, transparent)',
                color: 'var(--evcc-primary)',
              }}
            >
              Self-Consumption {flow.selfConsumptionPct}%
            </span>
            <span
              className="rounded-full px-3 py-1"
              style={{
                backgroundColor: 'color-mix(in srgb, var(--evcc-co2) 16%, transparent)',
                color: 'var(--evcc-co2)',
              }}
            >
              EV Solar {flow.evSolarSharePct}%
            </span>
            <span
              className="hidden rounded-full px-3 py-1 sm:inline-block evcc-subcard"
              style={{ color: 'var(--evcc-muted)' }}
              title="Exact power conservation check: In === Out"
            >
              Balance {totalPowerIn.toFixed(2)} = {totalPowerOut.toFixed(2)} kW
            </span>
          </div>
        </div>

        {/* Animated SVG Energy Flow Topology */}
        <div className="evcc-subcard relative overflow-hidden p-3 sm:p-4">
          <svg
            data-testid="evcc-flow-svg"
            viewBox="0 0 820 350"
            className="h-auto w-full select-none"
            role="img"
            aria-label={`Home energy flow: Solar PV ${flow.pvProductionKw.toFixed(1)} kW, Battery ${simulator.batterySocPct}%, Home ${flow.homeLoadKw.toFixed(1)} kW, EV ${flow.evTotalKw.toFixed(1)} kW, Grid ${flow.gridPowerKw >= 0 ? 'Import' : 'Export'} ${Math.abs(flow.gridPowerKw).toFixed(1)} kW`}
          >
            <defs>
              <radialGradient id="evccHubGlow" cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="var(--evcc-primary)" stopOpacity="0.24" />
                <stop offset="100%" stopColor="var(--evcc-primary)" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* Subtle background grid glow */}
            <circle cx="410" cy="175" r="115" fill="url(#evccHubGlow)" />

            {/* === FLOW PATHS === */}
            {/* 1. Solar PV (410, 62) -> HEMS Hub (410, 175) */}
            <path
              d="M 410 74 L 410 132"
              fill="none"
              stroke="var(--evcc-grid-line)"
              strokeWidth="4"
              strokeLinecap="round"
            />
            {flow.pvProductionKw > 0.05 && (
              <path
                d="M 410 74 L 410 132"
                fill="none"
                stroke="var(--evcc-dark-green)"
                strokeWidth={strokeWidthForKw(flow.pvProductionKw)}
                strokeLinecap="round"
                className="evcc-flow-line-forward"
                style={flowDurationStyle(flow.pvProductionKw)}
              />
            )}

            {/* 2. Utility Grid (120, 175) <-> HEMS Hub (366, 175) */}
            <path
              d="M 188 175 L 364 175"
              fill="none"
              stroke="var(--evcc-grid-line)"
              strokeWidth="4"
              strokeLinecap="round"
            />
            {flow.gridImportKw > 0.05 && (
              <path
                d="M 188 175 L 364 175"
                fill="none"
                stroke="var(--evcc-red)"
                strokeWidth={strokeWidthForKw(flow.gridImportKw)}
                strokeLinecap="round"
                className="evcc-flow-line-forward"
                style={flowDurationStyle(flow.gridImportKw)}
              />
            )}
            {flow.gridExportKw > 0.05 && (
              <path
                d="M 188 175 L 364 175"
                fill="none"
                stroke="var(--evcc-yellow)"
                strokeWidth={strokeWidthForKw(flow.gridExportKw)}
                strokeLinecap="round"
                className="evcc-flow-line-reverse"
                style={flowDurationStyle(flow.gridExportKw)}
              />
            )}

            {/* 3. HEMS Hub (456, 175) <-> Home Battery (632, 175) */}
            <path
              d="M 456 175 L 632 175"
              fill="none"
              stroke="var(--evcc-grid-line)"
              strokeWidth="4"
              strokeLinecap="round"
            />
            {flow.batteryChargeKw > 0.05 && (
              <path
                d="M 456 175 L 632 175"
                fill="none"
                stroke="var(--evcc-darker-green)"
                strokeWidth={strokeWidthForKw(flow.batteryChargeKw)}
                strokeLinecap="round"
                className="evcc-flow-line-forward"
                style={flowDurationStyle(flow.batteryChargeKw)}
              />
            )}
            {flow.batteryDischargeKw > 0.05 && (
              <path
                d="M 456 175 L 632 175"
                fill="none"
                stroke="var(--evcc-dark-green)"
                strokeWidth={strokeWidthForKw(flow.batteryDischargeKw)}
                strokeLinecap="round"
                className="evcc-flow-line-reverse"
                style={flowDurationStyle(flow.batteryDischargeKw)}
              />
            )}

            {/* 4. HEMS Hub (380, 212) -> Home Load (230, 286) */}
            <path
              d="M 380 212 C 335 248, 290 250, 240 272"
              fill="none"
              stroke="var(--evcc-grid-line)"
              strokeWidth="4"
              strokeLinecap="round"
            />
            {flow.homeLoadKw > 0.05 && (
              <path
                d="M 380 212 C 335 248, 290 250, 240 272"
                fill="none"
                stroke={flow.gridToHomeKw > flow.homeLoadKw * 0.5 ? 'var(--evcc-orange)' : 'var(--evcc-dark-green)'}
                strokeWidth={strokeWidthForKw(flow.homeLoadKw)}
                strokeLinecap="round"
                className="evcc-flow-line-forward"
                style={flowDurationStyle(flow.homeLoadKw)}
              />
            )}

            {/* 5. HEMS Hub (440, 212) -> EV Wallboxes (580, 272) */}
            <path
              d="M 440 212 C 485 248, 530 250, 580 272"
              fill="none"
              stroke="var(--evcc-grid-line)"
              strokeWidth="4"
              strokeLinecap="round"
            />
            {flow.evTotalKw > 0.05 && (
              <path
                d="M 440 212 C 485 248, 530 250, 580 272"
                fill="none"
                stroke={flow.evSolarSharePct >= 50 ? 'var(--evcc-dark-green)' : 'var(--evcc-orange)'}
                strokeWidth={strokeWidthForKw(flow.evTotalKw)}
                strokeLinecap="round"
                className="evcc-flow-line-forward"
                style={flowDurationStyle(flow.evTotalKw)}
              />
            )}

            {/* === FLOW LABELS ON LINES === */}
            {flow.pvProductionKw > 0.05 && (
              <g transform="translate(422, 108)">
                <text fill="var(--evcc-primary)" fontSize="11" fontWeight="700">
                  ↓ {flow.pvProductionKw.toFixed(1)} kW
                </text>
              </g>
            )}
            {Math.abs(flow.gridPowerKw) > 0.05 && (
              <g transform="translate(276, 164)">
                <text
                  textAnchor="middle"
                  fill={flow.gridImportKw > 0 ? 'var(--evcc-grid-badge)' : 'var(--evcc-export-text)'}
                  fontSize="11"
                  fontWeight="700"
                >
                  {flow.gridImportKw > 0
                    ? `→ Import ${flow.gridImportKw.toFixed(1)} kW`
                    : `← Export ${flow.gridExportKw.toFixed(1)} kW`}
                </text>
              </g>
            )}
            {Math.abs(flow.batteryPowerKw) > 0.05 && (
              <g transform="translate(544, 164)">
                <text textAnchor="middle" fill="var(--evcc-primary)" fontSize="11" fontWeight="700">
                  {flow.batteryChargeKw > 0
                    ? `→ Charge ${flow.batteryChargeKw.toFixed(1)} kW`
                    : `← Assist ${flow.batteryDischargeKw.toFixed(1)} kW`}
                </text>
              </g>
            )}

            {/* === NODES === */}
            {/* Top Node: Solar PV Rooftop */}
            <g transform="translate(310, 12)">
              <rect
                width="200"
                height="62"
                rx="14"
                fill="var(--evcc-surface)"
                stroke={flow.pvProductionKw > 0.05 ? 'var(--evcc-primary)' : 'var(--evcc-border)'}
                strokeWidth="1.5"
              />
              <circle cx="28" cy="31" r="14" fill="color-mix(in srgb, var(--evcc-primary) 16%, transparent)" />
              <circle cx="28" cy="31" r="6" fill="var(--evcc-primary)" />
              <text x="52" y="25" fill="var(--evcc-muted)" fontSize="10.5" fontWeight="700">
                SOLAR PV · {simulator.pvPeakKw.toFixed(1)} kWp
              </text>
              <text x="52" y="47" fill="var(--evcc-text)" fontSize="18" fontWeight="800">
                {flow.pvProductionKw.toFixed(2)} kW
              </text>
            </g>

            {/* Left Node: Utility Grid */}
            <g transform="translate(18, 134)">
              <rect
                width="170"
                height="82"
                rx="14"
                fill="var(--evcc-surface)"
                stroke={
                  flow.gridImportKw > 0.05
                    ? 'var(--evcc-red)'
                    : flow.gridExportKw > 0.05
                      ? 'var(--evcc-yellow)'
                      : 'var(--evcc-border)'
                }
                strokeWidth="1.5"
              />
              <text x="16" y="24" fill="var(--evcc-muted)" fontSize="10.5" fontWeight="700">
                UTILITY GRID
              </text>
              <text x="16" y="48" fill="var(--evcc-text)" fontSize="18" fontWeight="800">
                {flow.gridImportKw > 0.05
                  ? `+${flow.gridImportKw.toFixed(2)} kW`
                  : flow.gridExportKw > 0.05
                    ? `-${flow.gridExportKw.toFixed(2)} kW`
                    : '0.00 kW'}
              </text>
              <text
                x="16"
                y="67"
                fill={
                  flow.gridImportKw > 0.05
                    ? 'var(--evcc-grid-badge)'
                    : flow.gridExportKw > 0.05
                      ? 'var(--evcc-export-text)'
                      : 'var(--evcc-muted)'
                }
                fontSize="11"
                fontWeight="700"
              >
                {flow.gridImportKw > 0.05
                  ? `Importing · ${formatMoney(flow.currentTariffPrice, currency)}/kWh`
                  : flow.gridExportKw > 0.05
                    ? `Exporting · +${formatMoney(simulator.feedInTariff, currency)}/kWh`
                    : 'Zero Grid Exchange'}
              </text>
            </g>

            {/* Center Hub: Home HEMS */}
            <g transform="translate(410, 175)">
              <circle
                r="46"
                fill="var(--evcc-surface)"
                stroke="var(--evcc-primary)"
                strokeWidth="2"
                className="evcc-pulse-ring"
              />
              <circle r="41" fill="var(--evcc-surface)" stroke="var(--evcc-border)" strokeWidth="1" />
              <text textAnchor="middle" y="-8" fill="var(--evcc-muted)" fontSize="9.5" fontWeight="700">
                HEMS
              </text>
              <text textAnchor="middle" y="12" fill="var(--evcc-primary)" fontSize="18" fontWeight="800">
                {flow.selfConsumptionPct}%
              </text>
              <text textAnchor="middle" y="26" fill="var(--evcc-muted)" fontSize="9" fontWeight="600">
                SELF-USE
              </text>
            </g>

            {/* Right Node: Home Battery */}
            <g transform="translate(632, 134)">
              <rect
                width="170"
                height="82"
                rx="14"
                fill="var(--evcc-surface)"
                stroke={Math.abs(flow.batteryPowerKw) > 0.05 ? 'var(--evcc-darker-green)' : 'var(--evcc-border)'}
                strokeWidth="1.5"
              />
              <text x="16" y="24" fill="var(--evcc-muted)" fontSize="10.5" fontWeight="700">
                BATTERY · {simulator.batteryCapacityKwh} kWh
              </text>
              <text x="16" y="48" fill="var(--evcc-text)" fontSize="18" fontWeight="800">
                {simulator.batterySocPct}% SoC
              </text>
              {/* Battery fill bar */}
              <rect x="16" y="58" width="138" height="7" rx="3.5" fill="var(--evcc-border)" />
              <rect
                x="16"
                y="58"
                width={Math.max(4, (138 * simulator.batterySocPct) / 100)}
                height="7"
                rx="3.5"
                fill="var(--evcc-primary)"
              />
              <text x="16" y="76" fill="var(--evcc-muted)" fontSize="9.5" fontWeight="600">
                {flow.batteryChargeKw > 0.05
                  ? `Charging +${flow.batteryChargeKw.toFixed(1)} kW`
                  : flow.batteryDischargeKw > 0.05
                    ? `Discharging -${flow.batteryDischargeKw.toFixed(1)} kW`
                    : `Standby (Reserve ${simulator.batteryReserveSocPct}%)`}
              </text>
            </g>

            {/* Bottom-Left Node: Home Load */}
            <g transform="translate(96, 268)">
              <rect
                width="206"
                height="68"
                rx="14"
                fill="var(--evcc-surface)"
                stroke="var(--evcc-border)"
                strokeWidth="1.5"
              />
              <text x="18" y="25" fill="var(--evcc-muted)" fontSize="10.5" fontWeight="700">
                HOME LOAD
              </text>
              <text x="18" y="49" fill="var(--evcc-text)" fontSize="18" fontWeight="800">
                {flow.homeLoadKw.toFixed(2)} kW
              </text>
              <text x="122" y="48" fill="var(--evcc-muted)" fontSize="10.5" fontWeight="600">
                PV {flow.pvToHomeKw.toFixed(1)} kW
              </text>
            </g>

            {/* Bottom-Right Node: EV Wallboxes */}
            <g transform="translate(518, 268)">
              <rect
                width="224"
                height="68"
                rx="14"
                fill="var(--evcc-surface)"
                stroke={flow.evTotalKw > 0.05 ? 'var(--evcc-primary)' : 'var(--evcc-border)'}
                strokeWidth="1.5"
              />
              <text x="18" y="25" fill="var(--evcc-muted)" fontSize="10.5" fontWeight="700">
                EV WALLBOXES ({loadpoints.length})
              </text>
              <text x="18" y="49" fill="var(--evcc-text)" fontSize="18" fontWeight="800">
                {flow.evTotalKw.toFixed(2)} kW
              </text>
              <text x="132" y="48" fill="var(--evcc-primary)" fontSize="10.5" fontWeight="700">
                {flow.evTotalKw > 0.05 ? `${flow.evSolarSharePct}% Solar` : 'Standby'}
              </text>
            </g>
          </svg>

          {/* Signature evcc Horizontal Stacked Energyflow Bar */}
          <div className="mt-3 space-y-2 border-t pt-3" style={{ borderColor: 'var(--evcc-border)' }}>
            <div className="flex h-3.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--evcc-border)' }}>
              {barPvPct > 0 && (
                <div
                  style={{ width: `${barPvPct}%`, backgroundColor: 'var(--evcc-dark-green)' }}
                  title={`Direct PV Self-Consumption: ${(flow.pvToHomeKw + flow.pvToEvKw).toFixed(2)} kW`}
                />
              )}
              {barBatOutPct > 0 && (
                <div
                  style={{ width: `${barBatOutPct}%`, backgroundColor: 'var(--evcc-darker-green)' }}
                  title={`Battery Discharge: ${flow.batteryDischargeKw.toFixed(2)} kW`}
                />
              )}
              {barBatInPct > 0 && (
                <div
                  style={{ width: `${barBatInPct}%`, backgroundColor: '#076f20' }}
                  title={`Battery Charge: ${flow.batteryChargeKw.toFixed(2)} kW`}
                />
              )}
              {barExportPct > 0 && flow.gridExportKw > 0.05 && (
                <div
                  style={{ width: `${barExportPct}%`, backgroundColor: 'var(--evcc-yellow)' }}
                  title={`Grid Export: ${flow.gridExportKw.toFixed(2)} kW`}
                />
              )}
              {barGridInPct > 0 && flow.gridImportKw > 0.05 && (
                <div
                  style={{ width: `${barGridInPct}%`, backgroundColor: 'var(--evcc-red)' }}
                  title={`Grid Import: ${flow.gridImportKw.toFixed(2)} kW`}
                />
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-4">
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: 'var(--evcc-dark-green)' }} />
                  <span style={{ color: 'var(--evcc-muted)' }}>Direct PV</span>
                  <strong className="tabular-nums">{(flow.pvToHomeKw + flow.pvToEvKw).toFixed(1)} kW</strong>
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: 'var(--evcc-darker-green)' }} />
                  <span style={{ color: 'var(--evcc-muted)' }}>Battery</span>
                  <strong className="tabular-nums">
                    {flow.batteryPowerKw >= 0
                      ? `+${flow.batteryChargeKw.toFixed(1)} kW`
                      : `-${flow.batteryDischargeKw.toFixed(1)} kW`}
                  </strong>
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span
                  className="h-2.5 w-2.5 rounded-sm"
                  style={{
                    backgroundColor:
                      flow.gridImportKw > 0.05 ? 'var(--evcc-red)' : 'var(--evcc-yellow)',
                  }}
                />
                <span style={{ color: 'var(--evcc-muted)' }}>
                  {flow.gridImportKw > 0.05 ? 'Grid Import' : 'Grid Export'}
                </span>
                <strong className="tabular-nums">
                  {(flow.gridImportKw > 0.05 ? flow.gridImportKw : flow.gridExportKw).toFixed(1)} kW
                </strong>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Solar & Load Simulator */}
      <section className="evcc-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sliders className="h-4 w-4" style={{ color: 'var(--evcc-primary)' }} />
            <h2 className="text-sm font-bold uppercase tracking-wider">
              Solar &amp; Home Load Simulator
            </h2>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {SIMULATOR_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onUpdateSimulator(preset.patch)}
                title={preset.description}
                className="evcc-subcard cursor-pointer px-2.5 py-1 text-xs font-semibold transition-all hover:brightness-110"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="evcc-subcard block p-3">
            <div className="mb-2 flex items-center justify-between text-xs font-semibold">
              <span className="flex items-center gap-1.5" style={{ color: 'var(--evcc-muted)' }}>
                <Sun className="h-3.5 w-3.5" style={{ color: 'var(--evcc-primary)' }} />
                Time of Day
              </span>
              <span className="font-bold tabular-nums">{formatHourToClock(simulator.hourOfDay)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={23.75}
              step={0.25}
              value={simulator.hourOfDay}
              onChange={(e) => onUpdateSimulator({ hourOfDay: Number(e.target.value) })}
              className="evcc-range w-full"
            />
          </label>

          <label className="evcc-subcard block p-3">
            <div className="mb-2 flex items-center justify-between text-xs font-semibold">
              <span className="flex items-center gap-1.5" style={{ color: 'var(--evcc-muted)' }}>
                <Cloud className="h-3.5 w-3.5" />
                Cloud Cover
              </span>
              <span className="font-bold tabular-nums">{simulator.cloudCoverPct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={simulator.cloudCoverPct}
              onChange={(e) => onUpdateSimulator({ cloudCoverPct: Number(e.target.value) })}
              className="evcc-range w-full"
            />
          </label>

          <label className="evcc-subcard block p-3">
            <div className="mb-2 flex items-center justify-between text-xs font-semibold">
              <span className="flex items-center gap-1.5" style={{ color: 'var(--evcc-muted)' }}>
                <Home className="h-3.5 w-3.5" />
                Home Load
              </span>
              <span className="font-bold tabular-nums">{simulator.homeBaseLoadKw.toFixed(1)} kW</span>
            </div>
            <input
              type="range"
              min={0.2}
              max={5.5}
              step={0.1}
              value={simulator.homeBaseLoadKw}
              onChange={(e) => onUpdateSimulator({ homeBaseLoadKw: Number(e.target.value) })}
              className="evcc-range w-full"
            />
          </label>

          <label className="evcc-subcard block p-3">
            <div className="mb-2 flex items-center justify-between text-xs font-semibold">
              <span className="flex items-center gap-1.5" style={{ color: 'var(--evcc-muted)' }}>
                <BatteryCharging className="h-3.5 w-3.5" style={{ color: 'var(--evcc-primary)' }} />
                Battery SoC
              </span>
              <span className="font-bold tabular-nums">{simulator.batterySocPct}%</span>
            </div>
            <input
              type="range"
              min={10}
              max={100}
              step={1}
              value={simulator.batterySocPct}
              onChange={(e) => onUpdateSimulator({ batterySocPct: Number(e.target.value) })}
              className="evcc-range w-full"
            />
          </label>
        </div>
      </section>

      {/* Logged Session Toast Feedback */}
      {sessionLoggedBanner && (
        <div
          className="flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold"
          style={{
            backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 16%, transparent)',
            border: '1px solid color-mix(in srgb, var(--evcc-primary) 40%, transparent)',
            color: 'var(--evcc-primary)',
          }}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{sessionLoggedBanner}</span>
        </div>
      )}

      {/* EV Wallbox Loadpoints */}
      <section>
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wider">
            EV Wallbox Loadpoints
          </h2>
          <span className="text-xs" style={{ color: 'var(--evcc-muted)' }}>
            Primary loadpoint receives first PV surplus allocation
          </span>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {loadpoints.map((lp) => {
            const isActive = lp.id === activeLoadpointId;
            const live = powerResultById.get(lp.id);
            const limits = getLoadpointElectricalLimits(lp);
            const chargingKw = live?.chargingPowerKw ?? 0;
            const phases = live?.activePhases ?? 0;
            const amps = live?.currentAmps ?? 0;

            return (
              <article
                key={lp.id}
                onClick={() => onSelectLoadpoint(lp.id)}
                className="evcc-card cursor-pointer p-5 transition-all"
                style={{
                  borderColor: isActive ? 'var(--evcc-primary)' : 'var(--evcc-border)',
                  boxShadow: isActive
                    ? '0 0 0 1px color-mix(in srgb, var(--evcc-primary) 45%, transparent)'
                    : 'none',
                }}
              >
                {/* Loadpoint Header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <div
                      className="flex h-10 w-10 items-center justify-center rounded-xl"
                      style={{
                        backgroundColor: live?.chargingActive
                          ? 'color-mix(in srgb, var(--evcc-primary) 18%, transparent)'
                          : 'var(--evcc-surface-alt)',
                        color: live?.chargingActive ? 'var(--evcc-primary)' : 'var(--evcc-muted)',
                      }}
                    >
                      <Car className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-base font-bold">{lp.vehicleName}</h3>
                        {isActive && (
                          <span
                            className="rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase"
                            style={{
                              backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 18%, transparent)',
                              color: 'var(--evcc-primary)',
                            }}
                          >
                            Primary
                          </span>
                        )}
                      </div>
                      <p className="text-xs" style={{ color: 'var(--evcc-muted)' }}>
                        {lp.title} · {lp.batteryCapacityKwh} kWh pack · Max {limits.maxChargeKw.toFixed(1)} kW
                      </p>
                    </div>
                  </div>

                  {/* Active Mode & Phase Badge */}
                  <div className="text-right">
                    <div className="flex items-center justify-end gap-1.5">
                      <span
                        data-testid={isActive ? 'evcc-active-mode' : undefined}
                        className="rounded-lg px-2 py-0.5 text-xs font-bold"
                        style={{
                          backgroundColor:
                            lp.mode === 'off'
                              ? 'var(--evcc-surface-alt)'
                              : 'color-mix(in srgb, var(--evcc-primary) 18%, transparent)',
                          color: lp.mode === 'off' ? 'var(--evcc-muted)' : 'var(--evcc-primary)',
                        }}
                      >
                        {getChargeModeLabel(lp.mode)}
                      </span>
                      <span className="evcc-subcard px-2 py-0.5 text-xs font-bold tabular-nums">
                        {phases > 0 ? `${phases}P · ${amps.toFixed(1)}A` : 'Idle'}
                      </span>
                    </div>
                    <p
                      className="mt-1 text-lg font-extrabold tabular-nums"
                      style={{ color: chargingKw > 0.05 ? 'var(--evcc-primary)' : 'var(--evcc-muted)' }}
                    >
                      {chargingKw.toFixed(2)} kW
                    </p>
                  </div>
                </div>

                {/* Live Battery SoC Progress Bar with Target Marker */}
                <div className="mt-4">
                  <div className="mb-1.5 flex items-center justify-between text-xs font-semibold">
                    <span className="flex items-center gap-1.5">
                      <Plug className="h-3.5 w-3.5" style={{ color: 'var(--evcc-primary)' }} />
                      <span>{live?.statusLabel ?? 'Ready'}</span>
                    </span>
                    <span className="tabular-nums">
                      <strong>{lp.currentSocPct}%</strong>
                      <span style={{ color: 'var(--evcc-muted)' }}> → Target </span>
                      <strong
                        data-testid={isActive ? 'evcc-target-soc' : undefined}
                        style={{ color: 'var(--evcc-primary)' }}
                      >
                        {lp.targetSocPct}%
                      </strong>
                    </span>
                  </div>

                  <div
                    className="relative h-3 w-full overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--evcc-border)' }}
                  >
                    {/* Target range shade */}
                    <div
                      className="absolute inset-y-0 left-0 rounded-full opacity-25"
                      style={{
                        width: `${lp.targetSocPct}%`,
                        backgroundColor: 'var(--evcc-primary)',
                      }}
                    />
                    {/* Current SoC fill */}
                    <div
                      className="absolute inset-y-0 left-0 rounded-full transition-all duration-300"
                      style={{
                        width: `${lp.currentSocPct}%`,
                        backgroundColor: 'var(--evcc-primary)',
                      }}
                    />
                  </div>
                </div>

                {/* Authentic 4-Mode Segmented Control */}
                <div
                  className="mt-4 grid grid-cols-4 gap-1 rounded-xl p-1 evcc-subcard"
                  onClick={(e) => e.stopPropagation()}
                >
                  {MODES.map((m) => {
                    const selected = lp.mode === m.id;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        data-testid={isActive ? `evcc-mode-btn-${m.id}` : undefined}
                        onClick={() => {
                          onSelectLoadpoint(lp.id);
                          onUpdateLoadpoint(lp.id, { mode: m.id });
                        }}
                        className="cursor-pointer rounded-lg py-1.5 text-xs font-bold transition-all"
                        style={
                          selected
                            ? {
                                backgroundColor: 'var(--evcc-primary)',
                                color: 'var(--evcc-primary-fg)',
                              }
                            : { color: 'var(--evcc-muted)' }
                        }
                      >
                        {m.label}
                      </button>
                    );
                  })}
                </div>

                {/* Target SoC Slider + Departure + Phase + Price Cap */}
                <div
                  className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  <label className="evcc-subcard block p-3">
                    <div className="mb-1.5 flex items-center justify-between text-xs font-semibold">
                      <span style={{ color: 'var(--evcc-muted)' }}>Target SoC (50%–100%)</span>
                      <span className="font-bold tabular-nums">{lp.targetSocPct}%</span>
                    </div>
                    <input
                      type="range"
                      aria-label={`${lp.vehicleName} Target SoC`}
                      data-testid={isActive ? 'evcc-target-soc-slider' : undefined}
                      min={50}
                      max={100}
                      step={5}
                      value={lp.targetSocPct}
                      onChange={(e) => {
                        onSelectLoadpoint(lp.id);
                        onUpdateLoadpoint(lp.id, { targetSocPct: Number(e.target.value) });
                      }}
                      className="evcc-range w-full"
                    />
                  </label>

                  <div className="evcc-subcard flex items-center justify-between gap-2 p-3">
                    <div>
                      <div className="flex items-center gap-1 text-[11px] font-semibold" style={{ color: 'var(--evcc-muted)' }}>
                        <Clock className="h-3 w-3" />
                        <span>Departure</span>
                      </div>
                      <input
                        type="time"
                        aria-label={`${lp.vehicleName} Departure Time`}
                        value={lp.departureTime}
                        onChange={(e) =>
                          onUpdateLoadpoint(lp.id, { departureTime: e.target.value || '07:30' })
                        }
                        className="mt-1 rounded-md border bg-transparent px-1.5 py-0.5 text-xs font-bold tabular-nums"
                        style={{ borderColor: 'var(--evcc-border)' }}
                      />
                    </div>
                    <div className="text-right">
                      <div className="text-[11px] font-semibold" style={{ color: 'var(--evcc-muted)' }}>
                        Max Grid Cap
                      </div>
                      <div className="mt-1 flex items-center justify-end gap-1">
                        <input
                          type="number"
                          aria-label={`${lp.vehicleName} Max Grid Price`}
                          min={0.05}
                          max={0.8}
                          step={0.01}
                          value={lp.maxGridPrice}
                          onChange={(e) => {
                            const val = Number.parseFloat(e.target.value);
                            if (Number.isFinite(val) && val > 0) {
                              onUpdateLoadpoint(lp.id, { maxGridPrice: Math.round(val * 100) / 100 });
                            }
                          }}
                          className="w-16 rounded-md border bg-transparent px-1.5 py-0.5 text-right text-xs font-bold tabular-nums"
                          style={{ borderColor: 'var(--evcc-border)' }}
                        />
                        <span className="text-[11px]" style={{ color: 'var(--evcc-muted)' }}>
                          /kWh
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Footer Telemetry Row */}
                <div
                  className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3 text-xs"
                  style={{ borderColor: 'var(--evcc-border)' }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex flex-wrap items-center gap-3 tabular-nums">
                    <span>
                      <span style={{ color: 'var(--evcc-muted)' }}>Need: </span>
                      <strong>{live?.remainingKwh.toFixed(1) ?? '0.0'} kWh</strong>
                    </span>
                    <span>
                      <span style={{ color: 'var(--evcc-muted)' }}>ETA: </span>
                      <strong>
                        {live?.estimatedCompletionTime
                          ? `${formatDurationMinutes(live.estimatedMinutesToTarget)} (${live.estimatedCompletionTime})`
                          : '—'}
                      </strong>
                    </span>
                    <label className="flex items-center gap-1">
                      <span style={{ color: 'var(--evcc-muted)' }}>Phase:</span>
                      <select
                        aria-label={`${lp.vehicleName} phase switching`}
                        value={String(lp.phasesConfigured)}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const phasesConfigured: PhaseConfig =
                            raw === '1' ? 1 : raw === '3' ? 3 : 'auto';
                          onUpdateLoadpoint(lp.id, { phasesConfigured });
                        }}
                        className="rounded border bg-transparent px-1 py-0.5 text-xs font-semibold"
                        style={{ borderColor: 'var(--evcc-border)' }}
                      >
                        <option value="auto" className="text-black">Auto 1P/3P</option>
                        <option value="1" className="text-black">1P Only</option>
                        <option value="3" className="text-black">3P Only</option>
                      </select>
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={() => onLogQuickSession(lp.id)}
                    className="flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition-all hover:brightness-110"
                    style={{
                      backgroundColor: 'var(--evcc-surface-alt)',
                      border: '1px solid var(--evcc-border)',
                    }}
                  >
                    <PlusCircle className="h-3.5 w-3.5" style={{ color: 'var(--evcc-primary)' }} />
                    <span>Log Session</span>
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
