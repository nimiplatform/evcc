import { useMemo, useRef, useState } from 'react';
import {
  Download,
  Leaf,
  PiggyBank,
  Plus,
  Sun,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import {
  computeSessionMetrics,
  exportSessionsCsv,
  exportWorkspaceJson,
  parseWorkspaceJson,
  summarizeChargingSessions,
} from '../evcc/analytics';
import { formatMoney } from '../evcc/optimizer';
import { getChargeModeLabel } from '../evcc/physics';
import type {
  ChargeMode,
  ChargingSession,
  CurrencyCode,
  EvccWorkspace,
  LoadpointState,
} from '../evcc/types';

interface SessionsViewProps {
  readonly workspace: EvccWorkspace;
  readonly sessions: readonly ChargingSession[];
  readonly loadpoints: readonly LoadpointState[];
  readonly currency: CurrencyCode;
  readonly publicFastRate: number;
  readonly gridCo2GPerKwh: number;
  readonly onAddSession: (session: ChargingSession) => void;
  readonly onDeleteSession: (id: string) => void;
  readonly onRestoreWorkspace: (next: EvccWorkspace) => void;
}

function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function SessionsView({
  workspace,
  sessions,
  loadpoints,
  currency,
  publicFastRate,
  gridCo2GPerKwh,
  onAddSession,
  onDeleteSession,
  onRestoreWorkspace,
}: SessionsViewProps) {
  const [vehicleFilter, setVehicleFilter] = useState<string>('all');
  const [modeFilter, setModeFilter] = useState<string>('all');
  const [showAddForm, setShowAddForm] = useState<boolean>(false);
  const [restoreFeedback, setRestoreFeedback] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Add session form state
  const [formLpId, setFormLpId] = useState<string>(loadpoints[0]?.id ?? 'lp-carport');
  const [formMode, setFormMode] = useState<ChargeMode>('pv');
  const [formEnergy, setFormEnergy] = useState<string>('24.5');
  const [formSolarPct, setFormSolarPct] = useState<string>('88');
  const [formGridPrice, setFormGridPrice] = useState<string>('0.14');
  const [formNotes, setFormNotes] = useState<string>('Afternoon rooftop solar charge');

  const vehicles = useMemo(
    () => Array.from(new Set(sessions.map((s) => s.vehicleName))),
    [sessions],
  );

  const filteredSessions = useMemo(
    () =>
      sessions.filter((s) => {
        if (vehicleFilter !== 'all' && s.vehicleName !== vehicleFilter) return false;
        if (modeFilter !== 'all' && s.mode !== modeFilter) return false;
        return true;
      }),
    [sessions, vehicleFilter, modeFilter],
  );

  const summary = useMemo(
    () => summarizeChargingSessions(filteredSessions),
    [filteredSessions],
  );

  const handleExportCsv = () => {
    const csv = exportSessionsCsv(filteredSessions);
    downloadTextFile('evcc-charging-sessions.csv', csv, 'text/csv;charset=utf-8');
  };

  const handleExportBackup = () => {
    const json = exportWorkspaceJson(workspace);
    downloadTextFile('evcc-workspace-backup.json', json, 'application/json;charset=utf-8');
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseWorkspaceJson(text);
      if (!parsed) {
        setRestoreFeedback('Invalid evcc JSON backup file.');
        return;
      }
      onRestoreWorkspace(parsed);
      setRestoreFeedback(`Restored workspace with ${parsed.sessions.length} charging sessions.`);
    } catch {
      setRestoreFeedback('Could not read the selected JSON file.');
    }
  };

  const handleCreateSession = (e: React.FormEvent) => {
    e.preventDefault();
    const lp = loadpoints.find((item) => item.id === formLpId) ?? loadpoints[0]!;
    const energyKwh = Number.parseFloat(formEnergy);
    const solarSharePct = Number.parseFloat(formSolarPct);
    const gridPricePerKwh = Number.parseFloat(formGridPrice);
    if (!Number.isFinite(energyKwh) || energyKwh <= 0) return;

    const safeSolar = Number.isFinite(solarSharePct) ? Math.min(100, Math.max(0, solarSharePct)) : 0;
    const safePrice = Number.isFinite(gridPricePerKwh) && gridPricePerKwh >= 0 ? gridPricePerKwh : 0.16;

    const metrics = computeSessionMetrics({
      energyKwh,
      solarSharePct: safeSolar,
      gridPricePerKwh: safePrice,
      publicFastRate,
      gridCo2GPerKwh,
    });

    const now = new Date();
    const start = new Date(now.getTime() - 3 * 3_600_000);
    onAddSession({
      id: `sess-${Date.now()}`,
      startedAt: start.toISOString().slice(0, 19),
      endedAt: now.toISOString().slice(0, 19),
      loadpointTitle: lp.title,
      vehicleName: lp.vehicleName,
      mode: formMode,
      energyKwh: Math.round(energyKwh * 100) / 100,
      solarSharePct: Math.round(safeSolar),
      gridPricePerKwh: safePrice,
      gridCost: metrics.gridCost,
      publicFastRate,
      publicSavings: metrics.publicSavings,
      co2AvoidedKg: metrics.co2AvoidedKg,
      odometerKm: 28500,
      notes: formNotes.trim() || 'Manual charging session',
    });
    setShowAddForm(false);
  };

  return (
    <div className="space-y-6">
      {/* KPI Strip */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="evcc-card p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--evcc-muted)' }}>
            <Zap className="h-4 w-4" style={{ color: 'var(--evcc-primary)' }} />
            <span>Total Charged</span>
          </div>
          <div className="mt-1.5 text-2xl font-extrabold tabular-nums">
            {summary.totalEnergyKwh.toFixed(1)} <span className="text-xs font-semibold">kWh</span>
          </div>
          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--evcc-muted)' }}>
            {summary.sessionCount} sessions
          </div>
        </div>

        <div className="evcc-card p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--evcc-muted)' }}>
            <Sun className="h-4 w-4" style={{ color: 'var(--evcc-primary)' }} />
            <span>Solar Share</span>
          </div>
          <div
            className="mt-1.5 text-2xl font-extrabold tabular-nums"
            style={{ color: 'var(--evcc-primary)' }}
          >
            {summary.weightedSolarSharePct}%
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums" style={{ color: 'var(--evcc-muted)' }}>
            {summary.totalSolarKwh.toFixed(1)} kWh from PV
          </div>
        </div>

        <div className="evcc-card p-4">
          <div className="text-xs font-semibold" style={{ color: 'var(--evcc-muted)' }}>
            Home Grid Spend
          </div>
          <div className="mt-1.5 text-2xl font-extrabold tabular-nums">
            {formatMoney(summary.totalGridCost, currency)}
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums" style={{ color: 'var(--evcc-muted)' }}>
            Avg {formatMoney(summary.averageEffectiveRate, currency, 3)}/kWh
          </div>
        </div>

        <div className="evcc-card p-4">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--evcc-muted)' }}>
            <PiggyBank className="h-4 w-4" style={{ color: 'var(--evcc-primary)' }} />
            <span>Saved vs Fast DC</span>
          </div>
          <div
            className="mt-1.5 text-2xl font-extrabold tabular-nums"
            style={{ color: 'var(--evcc-primary)' }}
          >
            {formatMoney(summary.totalPublicSavings, currency)}
          </div>
          <div className="mt-0.5 text-[11px] tabular-nums" style={{ color: 'var(--evcc-muted)' }}>
            vs {formatMoney(publicFastRate, currency)}/kWh DC
          </div>
        </div>

        <div className="evcc-card col-span-2 p-4 lg:col-span-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--evcc-muted)' }}>
            <Leaf className="h-4 w-4" style={{ color: 'var(--evcc-co2)' }} />
            <span>CO₂ Avoided</span>
          </div>
          <div
            className="mt-1.5 text-2xl font-extrabold tabular-nums"
            style={{ color: 'var(--evcc-co2)' }}
          >
            {summary.totalCo2AvoidedKg.toFixed(1)} <span className="text-xs font-semibold">kg</span>
          </div>
          <div className="mt-0.5 text-[11px]" style={{ color: 'var(--evcc-muted)' }}>
            vs petrol vehicle
          </div>
        </div>
      </section>

      {/* Toolbar + Ledger Table */}
      <section className="evcc-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-base font-bold uppercase tracking-wider">
              Charging Sessions Ledger
            </h1>
            <p className="text-xs" style={{ color: 'var(--evcc-muted)' }}>
              Persisted locally in your browser · Export CSV or full workspace JSON backup
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter sessions by vehicle"
              value={vehicleFilter}
              onChange={(e) => setVehicleFilter(e.target.value)}
              className="evcc-subcard px-2.5 py-1.5 text-xs font-semibold"
            >
              <option value="all" className="text-black">All Vehicles</option>
              {vehicles.map((v) => (
                <option key={v} value={v} className="text-black">
                  {v}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter sessions by charge mode"
              value={modeFilter}
              onChange={(e) => setModeFilter(e.target.value)}
              className="evcc-subcard px-2.5 py-1.5 text-xs font-semibold"
            >
              <option value="all" className="text-black">All Modes</option>
              <option value="pv" className="text-black">PV</option>
              <option value="minpv" className="text-black">Min+PV</option>
              <option value="now" className="text-black">Fast</option>
            </select>

            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              className="flex cursor-pointer items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold"
              style={{
                backgroundColor: 'var(--evcc-primary)',
                color: 'var(--evcc-primary-fg)',
              }}
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Session</span>
            </button>

            <button
              type="button"
              onClick={handleExportCsv}
              className="evcc-subcard flex cursor-pointer items-center gap-1 px-2.5 py-1.5 text-xs font-semibold hover:brightness-110"
            >
              <Download className="h-3.5 w-3.5" />
              <span>CSV</span>
            </button>

            <button
              type="button"
              onClick={handleExportBackup}
              className="evcc-subcard flex cursor-pointer items-center gap-1 px-2.5 py-1.5 text-xs font-semibold hover:brightness-110"
            >
              <Download className="h-3.5 w-3.5" />
              <span>JSON Backup</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="evcc-subcard flex cursor-pointer items-center gap-1 px-2.5 py-1.5 text-xs font-semibold hover:brightness-110"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Restore</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportFile(file);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {restoreFeedback && (
          <div
            className="mb-4 rounded-xl px-3.5 py-2 text-xs font-semibold"
            style={{
              backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 14%, transparent)',
              color: 'var(--evcc-primary)',
            }}
          >
            {restoreFeedback}
          </div>
        )}

        {showAddForm && (
          <form
            onSubmit={handleCreateSession}
            className="evcc-subcard mb-5 grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 lg:grid-cols-6"
          >
            <label className="block text-xs">
              <span className="font-semibold" style={{ color: 'var(--evcc-muted)' }}>Loadpoint</span>
              <select
                value={formLpId}
                onChange={(e) => setFormLpId(e.target.value)}
                className="mt-1 w-full rounded-lg border bg-transparent px-2 py-1.5 font-semibold"
                style={{ borderColor: 'var(--evcc-border)' }}
              >
                {loadpoints.map((lp) => (
                  <option key={lp.id} value={lp.id} className="text-black">
                    {lp.vehicleName}
                  </option>
                ))}
              </select>
            </label>

            <label className="block text-xs">
              <span className="font-semibold" style={{ color: 'var(--evcc-muted)' }}>Mode</span>
              <select
                value={formMode}
                onChange={(e) => setFormMode(e.target.value as ChargeMode)}
                className="mt-1 w-full rounded-lg border bg-transparent px-2 py-1.5 font-semibold"
                style={{ borderColor: 'var(--evcc-border)' }}
              >
                <option value="pv" className="text-black">PV</option>
                <option value="minpv" className="text-black">Min+PV</option>
                <option value="now" className="text-black">Fast</option>
              </select>
            </label>

            <label className="block text-xs">
              <span className="font-semibold" style={{ color: 'var(--evcc-muted)' }}>Energy (kWh)</span>
              <input
                type="number"
                step="0.1"
                min="0.5"
                required
                value={formEnergy}
                onChange={(e) => setFormEnergy(e.target.value)}
                className="mt-1 w-full rounded-lg border bg-transparent px-2 py-1.5 font-bold tabular-nums"
                style={{ borderColor: 'var(--evcc-border)' }}
              />
            </label>

            <label className="block text-xs">
              <span className="font-semibold" style={{ color: 'var(--evcc-muted)' }}>Solar Share (%)</span>
              <input
                type="number"
                min="0"
                max="100"
                required
                value={formSolarPct}
                onChange={(e) => setFormSolarPct(e.target.value)}
                className="mt-1 w-full rounded-lg border bg-transparent px-2 py-1.5 font-bold tabular-nums"
                style={{ borderColor: 'var(--evcc-border)' }}
              />
            </label>

            <label className="block text-xs">
              <span className="font-semibold" style={{ color: 'var(--evcc-muted)' }}>Grid Rate</span>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={formGridPrice}
                onChange={(e) => setFormGridPrice(e.target.value)}
                className="mt-1 w-full rounded-lg border bg-transparent px-2 py-1.5 font-bold tabular-nums"
                style={{ borderColor: 'var(--evcc-border)' }}
              />
            </label>

            <div className="flex flex-col justify-end gap-1.5">
              <input
                type="text"
                placeholder="Notes"
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
                className="w-full rounded-lg border bg-transparent px-2 py-1 text-xs"
                style={{ borderColor: 'var(--evcc-border)' }}
              />
              <button
                type="submit"
                className="cursor-pointer rounded-lg py-1.5 text-xs font-bold"
                style={{
                  backgroundColor: 'var(--evcc-primary)',
                  color: 'var(--evcc-primary-fg)',
                }}
              >
                Save Session
              </button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr
                className="border-b"
                style={{ borderColor: 'var(--evcc-border)', color: 'var(--evcc-muted)' }}
              >
                <th className="py-2.5 pr-3 font-semibold">Date</th>
                <th className="py-2.5 pr-3 font-semibold">Vehicle &amp; Wallbox</th>
                <th className="py-2.5 pr-3 font-semibold">Mode</th>
                <th className="py-2.5 pr-3 text-right font-semibold">Energy</th>
                <th className="py-2.5 pr-3 text-right font-semibold">Solar %</th>
                <th className="py-2.5 pr-3 text-right font-semibold">Grid Cost</th>
                <th className="py-2.5 pr-3 text-right font-semibold">vs Fast DC</th>
                <th className="py-2.5 pr-3 text-right font-semibold">CO₂ Saved</th>
                <th className="py-2.5 text-right font-semibold">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y tabular-nums" style={{ borderColor: 'var(--evcc-border)' }}>
              {filteredSessions.map((session) => (
                <tr key={session.id}>
                  <td className="py-3 pr-3 whitespace-nowrap">
                    <div className="font-bold">{session.startedAt.slice(0, 10)}</div>
                    <div className="text-[11px]" style={{ color: 'var(--evcc-muted)' }}>
                      {session.startedAt.slice(11, 16)}–{session.endedAt.slice(11, 16)}
                    </div>
                  </td>
                  <td className="py-3 pr-3">
                    <div className="font-bold">{session.vehicleName}</div>
                    <div className="text-[11px]" style={{ color: 'var(--evcc-muted)' }}>
                      {session.loadpointTitle} · {session.notes}
                    </div>
                  </td>
                  <td className="py-3 pr-3">
                    <span
                      className="rounded-md px-2 py-0.5 text-[11px] font-bold"
                      style={{
                        backgroundColor: 'color-mix(in srgb, var(--evcc-primary) 15%, transparent)',
                        color: 'var(--evcc-primary)',
                      }}
                    >
                      {getChargeModeLabel(session.mode)}
                    </span>
                  </td>
                  <td className="py-3 pr-3 text-right font-bold">
                    {session.energyKwh.toFixed(1)} kWh
                  </td>
                  <td
                    className="py-3 pr-3 text-right font-bold"
                    style={{ color: session.solarSharePct >= 60 ? 'var(--evcc-primary)' : 'var(--evcc-muted)' }}
                  >
                    {Math.round(session.solarSharePct)}%
                  </td>
                  <td className="py-3 pr-3 text-right">
                    {formatMoney(session.gridCost, currency)}
                  </td>
                  <td
                    className="py-3 pr-3 text-right font-bold"
                    style={{ color: 'var(--evcc-primary)' }}
                  >
                    +{formatMoney(session.publicSavings, currency)}
                  </td>
                  <td
                    className="py-3 pr-3 text-right font-bold"
                    style={{ color: 'var(--evcc-co2)' }}
                  >
                    {session.co2AvoidedKg.toFixed(1)} kg
                  </td>
                  <td className="py-3 text-right">
                    <button
                      type="button"
                      aria-label={`Delete session ${session.id}`}
                      onClick={() => onDeleteSession(session.id)}
                      className="cursor-pointer rounded-md p-1.5 opacity-60 transition-opacity hover:opacity-100"
                      style={{ color: 'var(--evcc-red)' }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
