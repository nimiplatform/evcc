import { useState } from 'react';
import {
  BatteryCharging,
  Clock,
  Download,
  History,
  Home,
  Lock,
  LogOut,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Sun,
  Unlock,
  Zap,
} from 'lucide-react';
import { setLoadpointLimitSoc, setLoadpointMaxCurrent, setLoadpointMode } from '../evcc/api';
import type {
  EvccChargeMode,
  EvccConnectionInfo,
  EvccLiveSnapshot,
  EvccLoadpointState,
} from '../evcc/types';

interface EvccDashboardProps {
  readonly connection: EvccConnectionInfo;
  readonly snapshot: EvccLiveSnapshot | null;
  readonly hardwareControlUnlocked: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onToggleHardwareLock: (unlock: boolean) => Promise<void>;
  readonly onRefresh: () => Promise<void>;
  readonly onDisconnect: () => Promise<void>;
  readonly onOpenAdvisor: () => void;
}

function formatKw(watts: number): string {
  return `${(watts / 1000).toFixed(2)} kW`;
}

export function EvccDashboard({
  connection,
  snapshot,
  hardwareControlUnlocked,
  loading,
  error,
  onToggleHardwareLock,
  onRefresh,
  onDisconnect,
  onOpenAdvisor,
}: EvccDashboardProps) {
  const [tab, setTab] = useState<'telemetry' | 'tariffs' | 'sessions'>('telemetry');
  const [showUnlockModal, setShowUnlockModal] = useState(false);
  const [pendingWrite, setPendingWrite] = useState<
    | { readonly kind: 'mode'; readonly lp: EvccLoadpointState; readonly mode: EvccChargeMode }
    | { readonly kind: 'maxcurrent'; readonly lp: EvccLoadpointState; readonly amps: number }
    | { readonly kind: 'limitsoc'; readonly lp: EvccLoadpointState; readonly soc: number }
    | null
  >(null);
  const [mutating, setMutating] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionInfo, setActionInfo] = useState<string | null>(null);

  const executeConfirmedHardwareWrite = async () => {
    if (!pendingWrite) return;
    setMutating(true);
    setActionError(null);
    setActionInfo(null);
    try {
      if (pendingWrite.kind === 'mode') {
        await setLoadpointMode(connection.proxyBaseUrl, pendingWrite.lp.id, pendingWrite.mode);
        setActionInfo(`Updated ${pendingWrite.lp.title} mode to "${pendingWrite.mode}".`);
      } else if (pendingWrite.kind === 'maxcurrent') {
        await setLoadpointMaxCurrent(connection.proxyBaseUrl, pendingWrite.lp.id, pendingWrite.amps);
        setActionInfo(`Updated ${pendingWrite.lp.title} max current to ${pendingWrite.amps} A.`);
      } else if (pendingWrite.kind === 'limitsoc') {
        await setLoadpointLimitSoc(connection.proxyBaseUrl, pendingWrite.lp.id, pendingWrite.soc);
        setActionInfo(`Updated ${pendingWrite.lp.title} limit SoC to ${pendingWrite.soc}%.`);
      }
      setPendingWrite(null);
      await onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Hardware mutation blocked or failed.');
    } finally {
      setMutating(false);
    }
  };

  const exportSessionsCsv = () => {
    if (!snapshot || snapshot.sessions.length === 0) return;
    const header = 'id,created,finished,loadpoint,vehicle,chargedEnergyKwh,solarPercentage,price,co2PerKWh';
    const rows = snapshot.sessions.map((s) =>
      [
        s.id,
        JSON.stringify(s.created),
        JSON.stringify(s.finished),
        JSON.stringify(s.loadpoint),
        JSON.stringify(s.vehicle),
        s.chargedEnergyKwh,
        s.solarPercentage ?? '',
        s.price ?? '',
        s.co2PerKWh ?? '',
      ].join(','),
    );
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `evcc-sessions-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="min-h-full flex flex-col">
      <header className="bg-[var(--evcc-surface)] border-b border-[var(--evcc-border)] px-5 py-3 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-8 w-8 rounded-lg bg-[var(--evcc-primary)] text-[var(--evcc-primary-fg)] flex items-center justify-center shrink-0">
            <Zap className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <div className="font-bold text-sm truncate">
              {snapshot?.siteTitle || connection.label} · evcc {snapshot?.version || ''}
            </div>
            <div className="text-xs text-[var(--evcc-muted)] truncate">
              {connection.serverOrigin}
              {snapshot?.fetchedAt ? ` · Live poll ${snapshot.fetchedAt.slice(11, 19)}Z` : ''}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--evcc-border)] text-xs font-medium"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Poll Now
          </button>
          <button
            type="button"
            onClick={onOpenAdvisor}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--evcc-primary)] text-[var(--evcc-primary-fg)] text-xs font-semibold"
          >
            <Sparkles className="h-3.5 w-3.5" />
            AI Advisor
          </button>
          <button
            type="button"
            onClick={() => void onDisconnect()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--evcc-border)] text-xs font-medium"
          >
            <LogOut className="h-3.5 w-3.5" />
            Disconnect
          </button>
        </div>
      </header>

      <div
        className={`px-5 py-2 border-b text-xs flex flex-wrap items-center justify-between gap-2 ${
          hardwareControlUnlocked
            ? 'bg-amber-50 border-amber-300 text-amber-800'
            : 'bg-emerald-50 border-emerald-200 text-emerald-800'
        }`}
      >
        <div className="flex items-center gap-2 font-medium">
          {hardwareControlUnlocked ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
          {hardwareControlUnlocked
            ? 'Hardware Control Unlocked — live loadpoint mode/current/SoC writes require per-action confirmation'
            : 'Fail-Closed Read-Only Telemetry Mode — live EV charger and battery writes are locked at main-process proxy'}
        </div>
        {hardwareControlUnlocked ? (
          <button
            type="button"
            onClick={() => void onToggleHardwareLock(false)}
            className="px-2.5 py-1 rounded border border-amber-500 font-semibold"
          >
            Re-Lock Read-Only Mode
          </button>
        ) : (
          <button
            type="button"
            onClick={() => setShowUnlockModal(true)}
            className="px-2.5 py-1 rounded border border-emerald-600 font-semibold"
          >
            Unlock Hardware Control
          </button>
        )}
      </div>

      <nav className="bg-[var(--evcc-surface)] border-b border-[var(--evcc-border)] px-5 flex items-center gap-4 text-sm">
        {(
          [
            ['telemetry', 'Live Telemetry & Loadpoints', Zap],
            ['tariffs', 'Tariffs & Forecast', Clock],
            ['sessions', 'Charging Sessions', History],
          ] as const
        ).map(([id, title, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`py-2.5 inline-flex items-center gap-2 border-b-2 font-medium ${
              tab === id
                ? 'border-[var(--evcc-primary)] text-[var(--evcc-text)]'
                : 'border-transparent text-[var(--evcc-muted)]'
            }`}
          >
            <Icon className="h-4 w-4" />
            {title}
          </button>
        ))}
      </nav>

      <main className="flex-1 p-5 max-w-6xl w-full mx-auto space-y-5">
        {(error || actionError) && (
          <div className="rounded-lg border border-red-300 bg-red-50 px-4 py-2.5 text-sm text-red-700">
            {error || actionError}
          </div>
        )}
        {actionInfo && (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
            {actionInfo}
          </div>
        )}

        {tab === 'telemetry' && snapshot && (
          <>
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="evcc-card p-4 space-y-1">
                <div className="text-xs text-[var(--evcc-muted)] flex items-center gap-1.5">
                  <Sun className="h-3.5 w-3.5 text-amber-500" /> Solar PV
                </div>
                <div className="text-xl font-bold tabular-nums">{formatKw(snapshot.pvPowerW)}</div>
              </div>
              <div className="evcc-card p-4 space-y-1">
                <div className="text-xs text-[var(--evcc-muted)] flex items-center gap-1.5">
                  <Zap className="h-3.5 w-3.5 text-orange-500" /> Grid ({snapshot.gridPowerW >= 0 ? 'Import' : 'Export'})
                </div>
                <div className="text-xl font-bold tabular-nums">{formatKw(Math.abs(snapshot.gridPowerW))}</div>
              </div>
              <div className="evcc-card p-4 space-y-1">
                <div className="text-xs text-[var(--evcc-muted)] flex items-center gap-1.5">
                  <Home className="h-3.5 w-3.5 text-blue-500" /> Home Load
                </div>
                <div className="text-xl font-bold tabular-nums">{formatKw(snapshot.homePowerW)}</div>
              </div>
              <div className="evcc-card p-4 space-y-1">
                <div className="text-xs text-[var(--evcc-muted)] flex items-center gap-1.5">
                  <BatteryCharging className="h-3.5 w-3.5 text-emerald-600" /> Battery
                </div>
                <div className="text-xl font-bold tabular-nums">
                  {snapshot.batterySoc !== null ? `${Math.round(snapshot.batterySoc)}%` : '—'}{' '}
                  <span className="text-xs font-normal text-[var(--evcc-muted)]">
                    ({formatKw(snapshot.batteryPowerW)})
                  </span>
                </div>
              </div>
            </section>

            <section className="space-y-3">
              <h2 className="text-base font-bold">Loadpoints ({snapshot.loadpoints.length})</h2>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {snapshot.loadpoints.map((lp) => (
                  <div key={lp.id} className="evcc-card p-5 space-y-4">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="font-bold text-sm">{lp.title}</h3>
                        <p className="text-xs text-[var(--evcc-muted)]">
                          {lp.vehicleTitle || lp.vehicleName || 'No vehicle'} ·{' '}
                          {lp.charging ? 'Charging' : lp.connected ? 'Connected' : 'Disconnected'}
                        </p>
                      </div>
                      <div className="text-right tabular-nums">
                        <div className="text-lg font-bold text-[var(--evcc-primary)]">
                          {formatKw(lp.chargePowerW)}
                        </div>
                        <div className="text-xs text-[var(--evcc-muted)]">
                          {lp.activePhases}P · {lp.vehicleSoc !== null ? `SoC ${Math.round(lp.vehicleSoc)}%` : 'SoC —'}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs font-medium text-[var(--evcc-muted)]">
                        Charge Mode (current: <strong>{lp.mode.toUpperCase()}</strong>)
                      </div>
                      <div className="grid grid-cols-5 gap-1.5 text-xs">
                        {(['off', 'smart', 'pv', 'minpv', 'now'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            disabled={!hardwareControlUnlocked || mutating}
                            onClick={() => setPendingWrite({ kind: 'mode', lp, mode })}
                            className={`py-1.5 rounded-lg border font-semibold uppercase disabled:opacity-45 ${
                              lp.mode === mode
                                ? 'bg-[var(--evcc-primary)] text-[var(--evcc-primary-fg)] border-[var(--evcc-primary)]'
                                : 'border-[var(--evcc-border)]'
                            }`}
                          >
                            {mode}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-2 border-t border-[var(--evcc-border)]">
                      <span>
                        Current: <strong>{lp.minCurrentA}–{lp.maxCurrentA} A</strong> · Limit SoC:{' '}
                        <strong>{lp.limitSoc}%</strong>
                      </span>
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={!hardwareControlUnlocked || mutating}
                          onClick={() =>
                            setPendingWrite({
                              kind: 'maxcurrent',
                              lp,
                              amps: lp.maxCurrentA >= 16 ? 10 : 16,
                            })
                          }
                          className="px-2 py-1 rounded border border-[var(--evcc-border)] disabled:opacity-40"
                        >
                          Set {lp.maxCurrentA >= 16 ? '10A' : '16A'}
                        </button>
                        <button
                          type="button"
                          disabled={!hardwareControlUnlocked || mutating}
                          onClick={() =>
                            setPendingWrite({
                              kind: 'limitsoc',
                              lp,
                              soc: lp.limitSoc === 80 ? 100 : 80,
                            })
                          }
                          className="px-2 py-1 rounded border border-[var(--evcc-border)] disabled:opacity-40"
                        >
                          Limit {lp.limitSoc === 80 ? '100%' : '80%'}
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}

        {tab === 'tariffs' && (
          <section className="space-y-3">
            <h2 className="text-base font-bold">Grid Tariff Forecast ({snapshot?.currency ?? 'EUR'}/kWh)</h2>
            {!snapshot || snapshot.gridForecast.length === 0 ? (
              <div className="evcc-card p-8 text-center text-sm text-[var(--evcc-muted)]">
                No tariff forecast slots returned by <code>/api/tariff/grid</code>.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs tabular-nums">
                {snapshot.gridForecast.slice(0, 24).map((slot, i) => (
                  <div key={i} className="evcc-card px-3.5 py-2.5 flex items-center justify-between">
                    <span className="text-[var(--evcc-muted)]">
                      {slot.start.slice(11, 16)} – {slot.end.slice(11, 16)}
                    </span>
                    <span className="font-bold">
                      {slot.value.toFixed(4)} {snapshot.currency}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {tab === 'sessions' && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Real Charging Sessions ({snapshot?.sessions.length ?? 0})</h2>
              <button
                type="button"
                disabled={!snapshot || snapshot.sessions.length === 0}
                onClick={exportSessionsCsv}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--evcc-border)] text-xs font-medium disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            </div>
            {!snapshot || snapshot.sessions.length === 0 ? (
              <div className="evcc-card p-8 text-center text-sm text-[var(--evcc-muted)]">
                No charging sessions returned by <code>/api/sessions</code>.
              </div>
            ) : (
              <div className="space-y-2">
                {snapshot.sessions.map((s) => (
                  <div key={s.id} className="evcc-card p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                    <div>
                      <div className="font-semibold text-sm">
                        {s.vehicle} · {s.loadpoint}
                      </div>
                      <div className="text-[var(--evcc-muted)]">{s.created} → {s.finished}</div>
                    </div>
                    <div className="text-right">
                      <div className="font-bold">{s.chargedEnergyKwh.toFixed(2)} kWh</div>
                      <div className="text-[var(--evcc-muted)]">
                        {s.solarPercentage !== null ? `Solar ${Math.round(s.solarPercentage)}%` : ''}
                        {s.price !== null ? ` · ${s.price.toFixed(2)} ${snapshot.currency}` : ''}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {showUnlockModal && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="evcc-card max-w-md w-full p-5 space-y-4">
            <div className="flex items-center gap-2 text-amber-700 font-bold">
              <ShieldAlert className="h-5 w-5" />
              Unlock Live EV Charger Control?
            </div>
            <p className="text-xs text-[var(--evcc-muted)] leading-relaxed">
              Unlocking permits explicitly confirmed charger mode, current (6–32A), and SoC limit commands to{' '}
              <strong>{connection.serverOrigin}</strong>. Verify your wallbox electrical safety before changing
              live settings. Control automatically re-locks on disconnect.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowUnlockModal(false)}
                className="px-3 py-1.5 rounded border border-[var(--evcc-border)] text-xs"
              >
                Keep Locked
              </button>
              <button
                type="button"
                onClick={async () => {
                  await onToggleHardwareLock(true);
                  setShowUnlockModal(false);
                }}
                className="px-3 py-1.5 rounded bg-amber-600 text-white text-xs font-semibold"
              >
                Unlock Hardware Writes
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingWrite && (
        <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
          <div className="evcc-card max-w-md w-full p-5 space-y-4">
            <h3 className="font-bold text-base">Confirm Live Hardware Mutation</h3>
            <p className="text-xs text-[var(--evcc-muted)]">
              Send live command to <strong>{pendingWrite.lp.title}</strong> on{' '}
              <strong>{connection.serverOrigin}</strong>:{' '}
              {pendingWrite.kind === 'mode'
                ? `set charge mode to "${pendingWrite.mode.toUpperCase()}"`
                : pendingWrite.kind === 'maxcurrent'
                  ? `set max current to ${pendingWrite.amps} A`
                  : `set limit SoC to ${pendingWrite.soc}%`}
              ?
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingWrite(null)}
                className="px-3 py-1.5 rounded border border-[var(--evcc-border)] text-xs"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mutating}
                onClick={() => void executeConfirmedHardwareWrite()}
                className="px-3 py-1.5 rounded bg-[var(--evcc-primary)] text-[var(--evcc-primary-fg)] text-xs font-semibold"
              >
                {mutating ? 'Sending...' : 'Confirm & Send'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
