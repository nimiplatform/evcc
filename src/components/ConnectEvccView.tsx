import { useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, KeyRound, Link2, Lock, ShieldCheck, Zap } from 'lucide-react';
import type {
  EvccConnectionInfo,
  EvccConnectionTestResult,
  EvccReconnectHint,
} from '../evcc/types';

interface ConnectEvccViewProps {
  readonly reconnectHint: EvccReconnectHint | null;
  readonly onConnected: (connection: EvccConnectionInfo) => void;
}

export function ConnectEvccView({ reconnectHint, onConnected }: ConnectEvccViewProps) {
  const [serverUrl, setServerUrl] = useState(reconnectHint?.serverUrl ?? 'http://127.0.0.1:7070');
  const [authTab, setAuthTab] = useState<'none' | 'api-key' | 'password'>('none');
  const [apiKey, setApiKey] = useState('');
  const [password, setPassword] = useState('');
  const [label, setLabel] = useState(reconnectHint?.label ?? '');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<EvccConnectionTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const host = window.evccNimiHost;

  const handleTest = async () => {
    if (!host) {
      setError('Native Electron host bridge is unavailable.');
      return;
    }
    setError(null);
    setTestResult(null);
    setTesting(true);
    try {
      const res = await host.testConnection({
        serverUrl: serverUrl.trim(),
        authMode: authTab === 'api-key' ? 'api-key' : 'none',
        secret: authTab === 'api-key' ? apiKey.trim() : undefined,
      });
      setTestResult(res);
      if (!res.ok) setError(res.error ?? 'Connection test failed.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setTesting(false);
    }
  };

  const handleConnect = async (event: FormEvent) => {
    event.preventDefault();
    if (!host) {
      setError('Native Electron host bridge is unavailable.');
      return;
    }
    setError(null);
    setSaving(true);
    try {
      if (authTab === 'password') {
        const res = await host.loginAdminAndSave({
          serverUrl: serverUrl.trim(),
          password,
          label: label.trim() || undefined,
        });
        if (!res.ok || !res.connection) {
          setError(res.error ?? 'evcc admin login failed.');
          return;
        }
        setPassword('');
        onConnected(res.connection);
        return;
      }

      const verified = await host.testConnection({
        serverUrl: serverUrl.trim(),
        authMode: authTab === 'api-key' ? 'api-key' : 'none',
        secret: authTab === 'api-key' ? apiKey.trim() : undefined,
      });
      setTestResult(verified);
      if (!verified.ok) {
        setError(verified.error ?? 'Unable to verify evcc /api/state endpoint.');
        return;
      }
      const saved = await host.saveConnection({
        serverUrl: verified.serverUrl ?? serverUrl.trim(),
        authMode: authTab === 'api-key' ? 'api-key' : 'none',
        secret: authTab === 'api-key' ? apiKey.trim() : undefined,
        label: label.trim() || verified.siteTitle || undefined,
      });
      setApiKey('');
      onConnected(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to connect to evcc.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="min-h-full flex items-center justify-center p-6">
      <div className="w-full max-w-xl evcc-card p-6 space-y-5 shadow-sm">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-[var(--evcc-primary)] text-[var(--evcc-primary-fg)] flex items-center justify-center shrink-0">
            <Zap className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-bold">Connect to Self-Hosted evcc</h1>
            <p className="text-sm text-[var(--evcc-muted)]">
              Honest native OpenAPI 3.1 companion — zero fake solar physics or seeded sessions.
            </p>
          </div>
        </div>

        {reconnectHint && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-800 flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              Re-authenticate with <strong>{reconnectHint.serverUrl}</strong> ({reconnectHint.reason}).
            </span>
          </div>
        )}

        <form onSubmit={handleConnect} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="evcc-url" className="text-sm font-medium flex items-center gap-1.5">
              <Link2 className="h-4 w-4 text-[var(--evcc-muted)]" />
              evcc Server URL
            </label>
            <input
              id="evcc-url"
              type="url"
              required
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder="http://evcc.local:7070 or http://127.0.0.1:7070"
              className="w-full rounded-lg border border-[var(--evcc-border)] bg-[var(--evcc-surface-alt)] px-3 py-2 text-sm"
            />
            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={() => setServerUrl('http://127.0.0.1:7070')}
                className="text-xs px-2.5 py-1 rounded border border-[var(--evcc-border)]"
              >
                Localhost / evcc --demo (:7070)
              </button>
              <button
                type="button"
                onClick={() => setServerUrl('http://evcc.local:7070')}
                className="text-xs px-2.5 py-1 rounded border border-[var(--evcc-border)]"
              >
                LAN evcc.local:7070
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <span className="text-xs font-medium text-[var(--evcc-muted)]">Authentication (optional for LAN telemetry)</span>
            <div className="flex gap-2 text-xs">
              {(
                [
                  ['none', 'No Auth (LAN / --demo)'],
                  ['api-key', 'API Key (Bearer)'],
                  ['password', 'Admin Password'],
                ] as const
              ).map(([id, text]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setAuthTab(id)}
                  className={`px-2.5 py-1.5 rounded-lg border font-medium ${
                    authTab === id
                      ? 'bg-[var(--evcc-primary)] text-[var(--evcc-primary-fg)] border-[var(--evcc-primary)]'
                      : 'border-[var(--evcc-border)]'
                  }`}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>

          {authTab === 'api-key' && (
            <div className="space-y-1.5">
              <label htmlFor="evcc-api-key" className="text-sm font-medium flex items-center gap-1.5">
                <KeyRound className="h-4 w-4 text-[var(--evcc-muted)]" />
                evcc API Key
              </label>
              <input
                id="evcc-api-key"
                type="password"
                required
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Paste your evcc Bearer API key"
                className="w-full rounded-lg border border-[var(--evcc-border)] bg-[var(--evcc-surface-alt)] px-3 py-2 text-sm"
              />
            </div>
          )}

          {authTab === 'password' && (
            <div className="space-y-1.5">
              <label htmlFor="evcc-password" className="text-sm font-medium flex items-center gap-1.5">
                <Lock className="h-4 w-4 text-[var(--evcc-muted)]" />
                evcc Admin Password (exchanged for session cookie in main process; password is never stored)
              </label>
              <input
                id="evcc-password"
                type="password"
                required
                autoComplete="off"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-[var(--evcc-border)] bg-[var(--evcc-surface-alt)] px-3 py-2 text-sm"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="evcc-label" className="text-sm font-medium">
              Site Label (optional)
            </label>
            <input
              id="evcc-label"
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="e.g. Garage Solar Wallbox"
              className="w-full rounded-lg border border-[var(--evcc-border)] bg-[var(--evcc-surface-alt)] px-3 py-2 text-sm"
            />
          </div>

          {testResult?.ok && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800 flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>
                Verified <code>GET /api/state</code>: <strong>{testResult.siteTitle}</strong> (v
                {testResult.version}, {testResult.loadpointCount ?? 0} loadpoints)
              </span>
            </div>
          )}

          {error && (
            <div className="rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            {authTab !== 'password' && (
              <button
                type="button"
                onClick={handleTest}
                disabled={testing || saving || !serverUrl.trim()}
                className="px-4 py-2 rounded-lg border border-[var(--evcc-border)] text-sm font-medium disabled:opacity-50"
              >
                {testing ? 'Probing /api/state...' : 'Test Connection'}
              </button>
            )}
            <button
              type="submit"
              disabled={saving || testing || !serverUrl.trim()}
              className="px-4 py-2 rounded-lg bg-[var(--evcc-primary)] text-[var(--evcc-primary-fg)] text-sm font-semibold disabled:opacity-50"
            >
              {saving ? 'Connecting...' : 'Verify & Connect'}
            </button>
          </div>
        </form>

        <div className="pt-3 border-t border-[var(--evcc-border)] text-xs text-[var(--evcc-muted)] flex items-start gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5 text-[var(--evcc-primary)]" />
          <span>
            <strong>Fail-Closed Hardware Safety Lock:</strong> Always starts in Read-Only Telemetry Mode. Live
            charger mode, current, and SoC writes remain blocked by the main-process proxy unless explicitly
            unlocked and confirmed.
          </span>
        </div>
      </div>
    </div>
  );
}
