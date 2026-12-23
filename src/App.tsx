import { useCallback, useEffect, useRef, useState } from 'react';
import { AiStrategistDrawer } from './components/AiStrategistDrawer';
import { ConnectEvccView } from './components/ConnectEvccView';
import { EvccDashboard } from './components/EvccDashboard';
import { fetchEvccLiveSnapshot } from './evcc/api';
import type { EvccConnectionInfo, EvccLiveSnapshot, EvccReconnectHint } from './evcc/types';
import { createPassiveNimiLifecycleController, getAccountEpoch } from './nimi/runtime';

const POLL_INTERVAL_MS = 5000;

export function App() {
  const [connection, setConnection] = useState<EvccConnectionInfo | null>(null);
  const [reconnectHint, setReconnectHint] = useState<EvccReconnectHint | null>(null);
  const [snapshot, setSnapshot] = useState<EvccLiveSnapshot | null>(null);
  const [hardwareControlUnlocked, setHardwareControlUnlocked] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advisorOpen, setAdvisorOpen] = useState(false);
  const [bootstrapping, setBootstrapping] = useState(true);
  const fetchAbortRef = useRef<AbortController | null>(null);

  const loadSnapshot = useCallback(async (conn: EvccConnectionInfo) => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    const startEpoch = getAccountEpoch();
    setLoading(true);
    setError(null);
    try {
      const next = await fetchEvccLiveSnapshot(conn.proxyBaseUrl, { signal: controller.signal });
      if (controller.signal.aborted || startEpoch !== getAccountEpoch()) return;
      setSnapshot(next);
    } catch (err) {
      if (controller.signal.aborted || startEpoch !== getAccountEpoch()) return;
      setError(err instanceof Error ? err.message : 'Failed to poll evcc telemetry.');
    } finally {
      if (!controller.signal.aborted && startEpoch === getAccountEpoch()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const lifecycle = createPassiveNimiLifecycleController({
      onAbortInFlightWork: () => {
        fetchAbortRef.current?.abort();
      },
      onAccountSessionCleared: () => {
        fetchAbortRef.current?.abort();
        setSnapshot(null);
        setConnection(null);
        setHardwareControlUnlocked(false);
        setAdvisorOpen(false);
        void window.evccNimiHost?.disconnect().catch(() => undefined);
      },
    });
    return () => {
      lifecycle.dispose();
      fetchAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const host = window.evccNimiHost;
        if (!host) return;
        const [conn, hint, safety] = await Promise.all([
          host.getConnection(),
          host.getReconnectHint(),
          host.getHardwareSafetyState(),
        ]);
        if (!active) return;
        setReconnectHint(hint);
        setHardwareControlUnlocked(safety.hardwareControlUnlocked);
        if (conn) {
          setConnection(conn);
          await loadSnapshot(conn);
        }
      } finally {
        if (active) setBootstrapping(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadSnapshot]);

  // Live telemetry polling while connected
  useEffect(() => {
    if (!connection) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadSnapshot(connection);
      }
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [connection, loadSnapshot]);

  const handleConnected = (conn: EvccConnectionInfo) => {
    setReconnectHint(null);
    setHardwareControlUnlocked(false);
    setConnection(conn);
    void loadSnapshot(conn);
  };

  const handleToggleHardwareLock = async (unlock: boolean) => {
    const host = window.evccNimiHost;
    if (!host) return;
    const state = await host.setHardwareControlUnlocked(unlock);
    setHardwareControlUnlocked(state.hardwareControlUnlocked);
  };

  const handleDisconnect = async () => {
    fetchAbortRef.current?.abort();
    setSnapshot(null);
    setConnection(null);
    setHardwareControlUnlocked(false);
    setAdvisorOpen(false);
    await window.evccNimiHost?.disconnect();
  };

  if (bootstrapping) {
    return (
      <div className="min-h-full flex items-center justify-center text-sm text-[var(--evcc-muted)]">
        Initializing evcc Companion...
      </div>
    );
  }

  return (
    <>
      {!connection ? (
        <ConnectEvccView reconnectHint={reconnectHint} onConnected={handleConnected} />
      ) : (
        <EvccDashboard
          connection={connection}
          snapshot={snapshot}
          hardwareControlUnlocked={hardwareControlUnlocked}
          loading={loading}
          error={error}
          onToggleHardwareLock={handleToggleHardwareLock}
          onRefresh={() => loadSnapshot(connection)}
          onDisconnect={handleDisconnect}
          onOpenAdvisor={() => setAdvisorOpen(true)}
        />
      )}

      <AiStrategistDrawer
        open={advisorOpen}
        onClose={() => setAdvisorOpen(false)}
        snapshot={snapshot}
        serverOrigin={connection?.serverOrigin ?? null}
      />
    </>
  );
}

export default App;
