import { useEffect, useMemo, useRef, useState } from 'react';
import { AiStrategistDrawer } from './components/AiStrategistDrawer';
import { EnergyFlowView } from './components/EnergyFlowView';
import { Header, type ActiveTab } from './components/Header';
import { SessionsView } from './components/SessionsView';
import { TariffPlannerView } from './components/TariffPlannerView';
import { computeSessionMetrics } from './evcc/analytics';
import { buildHourlyForecast } from './evcc/optimizer';
import { computeEnergyFlow } from './evcc/physics';
import { loadEvccWorkspace, saveEvccWorkspace } from './evcc/storage';
import type {
  AiChargePlanProposal,
  AiSolarAuditReport,
  ChargingSession,
  EvccWorkspace,
  LoadpointState,
  SimulatorInputs,
  TariffPresetId,
} from './evcc/types';
import { attachEvccEnergyProvider } from './nimi/energy-provider';
import { startPassiveNimiLifecycleObserver } from './nimi/runtime';

export function App() {
  const [workspace, setWorkspace] = useState<EvccWorkspace>(() => loadEvccWorkspace());
  const [activeTab, setActiveTab] = useState<ActiveTab>('flow');
  const [aiDrawerOpen, setAiDrawerOpen] = useState<boolean>(false);
  const [sessionBanner, setSessionBanner] = useState<string | null>(null);

  const workspaceRef = useRef<EvccWorkspace>(workspace);
  workspaceRef.current = workspace;

  // Persist locally to localStorage on every workspace update
  useEffect(() => {
    saveEvccWorkspace(workspace);
  }, [workspace]);

  // Apply authentic evcc dark/light class on <html>
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.classList.toggle('dark', workspace.theme === 'dark');
    }
  }, [workspace.theme]);

  // Passive Nimi lifecycle observer & cross-app integration provider (zero startup prompts,
  // NEVER clears local evcc workspace on transient disconnect)
  useEffect(() => {
    const detachLifecycle = startPassiveNimiLifecycleObserver();
    const detachProvider = attachEvccEnergyProvider({
      readWorkspace: () => workspaceRef.current,
    });
    return () => {
      detachProvider();
      detachLifecycle();
    };
  }, []);

  const flow = useMemo(() => computeEnergyFlow(workspace), [workspace]);

  const activeLoadpoint = useMemo(
    () =>
      workspace.loadpoints.find((lp) => lp.id === workspace.activeLoadpointId) ??
      workspace.loadpoints[0]!,
    [workspace.loadpoints, workspace.activeLoadpointId],
  );

  const handleUpdateSimulator = (patch: Partial<SimulatorInputs>) => {
    setWorkspace((prev) => {
      const nextSim = { ...prev.simulator, ...patch };
      const solarCurveChanged =
        patch.cloudCoverPct !== undefined || patch.pvPeakKw !== undefined;
      return {
        ...prev,
        simulator: nextSim,
        hourlyForecast: solarCurveChanged
          ? buildHourlyForecast(prev.tariffPreset, nextSim.pvPeakKw, nextSim.cloudCoverPct)
          : prev.hourlyForecast,
      };
    });
  };

  const handleUpdateLoadpoint = (id: string, patch: Partial<LoadpointState>) => {
    setWorkspace((prev) => ({
      ...prev,
      loadpoints: prev.loadpoints.map((lp) =>
        lp.id === id ? { ...lp, ...patch } : lp,
      ),
    }));
  };

  const handleSelectTariffPreset = (preset: TariffPresetId) => {
    setWorkspace((prev) => ({
      ...prev,
      tariffPreset: preset,
      hourlyForecast: buildHourlyForecast(
        preset,
        prev.simulator.pvPeakKw,
        prev.simulator.cloudCoverPct,
      ),
    }));
  };

  const handleUpdateHourPrice = (hour: number, price: number) => {
    setWorkspace((prev) => ({
      ...prev,
      hourlyForecast: prev.hourlyForecast.map((pt) =>
        pt.hour === hour ? { ...pt, gridPrice: price } : pt,
      ),
    }));
  };

  const handleLogQuickSession = (loadpointId: string) => {
    const lp = workspace.loadpoints.find((item) => item.id === loadpointId);
    if (!lp) return;
    const live = flow.loadpoints.find((item) => item.loadpointId === loadpointId);
    const energyKwh = Math.max(
      4.5,
      Math.round(((live?.chargingPowerKw ?? 0) > 0.1 ? (live!.chargingPowerKw * 2.5) : lp.sessionAddedKwh) * 10) / 10,
    );
    const solarSharePct =
      (live?.chargingPowerKw ?? 0) > 0.1 ? flow.evSolarSharePct : lp.sessionSolarPct;
    const metrics = computeSessionMetrics({
      energyKwh,
      solarSharePct,
      gridPricePerKwh: flow.currentTariffPrice,
      publicFastRate: workspace.publicFastRate,
      gridCo2GPerKwh: workspace.gridCo2GPerKwh,
    });

    const now = new Date();
    const started = new Date(now.getTime() - 2.5 * 3_600_000);
    const nextSession: ChargingSession = {
      id: `sess-${Date.now()}`,
      startedAt: started.toISOString().slice(0, 19),
      endedAt: now.toISOString().slice(0, 19),
      loadpointTitle: lp.title,
      vehicleName: lp.vehicleName,
      mode: lp.mode === 'off' ? 'pv' : lp.mode,
      energyKwh,
      solarSharePct,
      gridPricePerKwh: flow.currentTariffPrice,
      gridCost: metrics.gridCost,
      publicFastRate: workspace.publicFastRate,
      publicSavings: metrics.publicSavings,
      co2AvoidedKg: metrics.co2AvoidedKg,
      odometerKm: lp.id === 'lp-carport' ? 28485 : 19395,
      notes: `Logged from live ${lp.mode.toUpperCase()} session`,
    };

    setWorkspace((prev) => ({
      ...prev,
      sessions: [nextSession, ...prev.sessions],
    }));
    setSessionBanner(
      `Logged ${energyKwh.toFixed(1)} kWh (${solarSharePct}% solar) for ${lp.vehicleName} to Sessions Ledger.`,
    );
    window.setTimeout(() => setSessionBanner(null), 3500);
  };

  const handleApplyAiPlan = (plan: AiChargePlanProposal) => {
    const targetId =
      workspace.loadpoints.some((lp) => lp.id === plan.loadpointId) && plan.loadpointId
        ? plan.loadpointId
        : activeLoadpoint.id;
    setWorkspace((prev) => ({
      ...prev,
      activeLoadpointId: targetId,
      loadpoints: prev.loadpoints.map((lp) =>
        lp.id === targetId
          ? {
              ...lp,
              mode: plan.mode,
              targetSocPct: plan.targetSocPct,
              departureTime: plan.departureTime,
              departureEnabled: true,
              maxGridPrice: plan.maxGridPrice,
            }
          : lp,
      ),
    }));
  };

  return (
    <div className="min-h-screen pb-14">
      <Header
        siteTitle={workspace.siteTitle}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        theme={workspace.theme}
        onToggleTheme={() =>
          setWorkspace((prev) => ({
            ...prev,
            theme: prev.theme === 'dark' ? 'light' : 'dark',
          }))
        }
        currency={workspace.currency}
        onToggleCurrency={() =>
          setWorkspace((prev) => ({
            ...prev,
            currency: prev.currency === 'EUR' ? 'USD' : 'EUR',
          }))
        }
        onOpenAiDrawer={() => setAiDrawerOpen(true)}
      />

      <main className="mx-auto max-w-7xl px-4 pt-6 sm:px-6">
        {activeTab === 'flow' && (
          <EnergyFlowView
            simulator={workspace.simulator}
            flow={flow}
            loadpoints={workspace.loadpoints}
            activeLoadpointId={activeLoadpoint.id}
            currency={workspace.currency}
            onUpdateSimulator={handleUpdateSimulator}
            onSelectLoadpoint={(id) =>
              setWorkspace((prev) => ({ ...prev, activeLoadpointId: id }))
            }
            onUpdateLoadpoint={handleUpdateLoadpoint}
            onLogQuickSession={handleLogQuickSession}
            sessionLoggedBanner={sessionBanner}
          />
        )}

        {activeTab === 'planner' && (
          <TariffPlannerView
            forecast={workspace.hourlyForecast}
            tariffPreset={workspace.tariffPreset}
            loadpoints={workspace.loadpoints}
            activeLoadpointId={activeLoadpoint.id}
            currentHour={workspace.simulator.hourOfDay}
            currency={workspace.currency}
            publicFastRate={workspace.publicFastRate}
            onSelectLoadpoint={(id) =>
              setWorkspace((prev) => ({ ...prev, activeLoadpointId: id }))
            }
            onSelectTariffPreset={handleSelectTariffPreset}
            onUpdateHourPrice={handleUpdateHourPrice}
            onApplyPlannerToLoadpoint={handleUpdateLoadpoint}
          />
        )}

        {activeTab === 'sessions' && (
          <SessionsView
            workspace={workspace}
            sessions={workspace.sessions}
            loadpoints={workspace.loadpoints}
            currency={workspace.currency}
            publicFastRate={workspace.publicFastRate}
            gridCo2GPerKwh={workspace.gridCo2GPerKwh}
            onAddSession={(session) =>
              setWorkspace((prev) => ({
                ...prev,
                sessions: [session, ...prev.sessions],
              }))
            }
            onDeleteSession={(id) =>
              setWorkspace((prev) => ({
                ...prev,
                sessions: prev.sessions.filter((s) => s.id !== id),
              }))
            }
            onRestoreWorkspace={(next) => setWorkspace(next)}
          />
        )}
      </main>

      <AiStrategistDrawer
        isOpen={aiDrawerOpen}
        workspace={workspace}
        activeLoadpoint={activeLoadpoint}
        onClose={() => setAiDrawerOpen(false)}
        onSavePlan={(plan: AiChargePlanProposal) =>
          setWorkspace((prev) => ({ ...prev, lastAiPlan: plan }))
        }
        onSaveAudit={(audit: AiSolarAuditReport) =>
          setWorkspace((prev) => ({ ...prev, lastAiAudit: audit }))
        }
        onApplyPlanToLoadpoint={handleApplyAiPlan}
      />
    </div>
  );
}

export default App;
