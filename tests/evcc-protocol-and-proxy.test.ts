// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  encodeEvccProxyBaseUrl,
  EvccConnectionStore,
  EvccOriginAllowlist,
  EVCC_USER_CONFIRMED_HEADER,
  handleEvccProxyRequest,
  loginEvccAdminPassword,
  testEvccConnection,
  type EvccSecretCipher,
} from '../src-electron/evcc-proxy';
import {
  fetchEvccLiveSnapshot,
  setLoadpointLimitSoc,
  setLoadpointMaxCurrent,
  setLoadpointMode,
  setVehicleMinSoc,
} from '../src/evcc/api';
import { startEvccTestServer, type EvccTestServerHandle } from './evcc-test-server';

const RENDERER_ORIGIN = 'https://evcc.invalid';

function createMockCipher(available = true): EvccSecretCipher {
  return {
    isAvailable: () => available,
    encrypt: (plaintext) => `ENC:${Buffer.from(plaintext, 'utf8').toString('base64')}`,
    decrypt: (ciphertext) => {
      if (!ciphertext.startsWith('ENC:')) throw new Error('Invalid ciphertext');
      return Buffer.from(ciphertext.slice(4), 'base64').toString('utf8');
    },
  };
}

describe('evcc OpenAPI 3.1 protocol, fail-closed hardware safety guard, and safeStorage custody', () => {
  const servers: EvccTestServerHandle[] = [];
  const tempDirs: string[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()!.close();
    while (tempDirs.length > 0) await rm(tempDirs.pop()!, { recursive: true, force: true });
  });

  it('reads live telemetry (/api/state, /api/tariff/grid, /api/sessions), enforces fail-closed hardware write lock by default, and executes confirmed mutations when unlocked', async () => {
    const server = await startEvccTestServer();
    servers.push(server);

    const probe = await testEvccConnection({ serverUrl: server.baseUrl });
    expect(probe.ok).toBe(true);
    expect(probe.siteTitle).toBe('Alpine Solar HEMS');
    expect(probe.loadpointCount).toBe(1);

    const adminLogin = await loginEvccAdminPassword({
      serverUrl: server.baseUrl,
      password: 'solar-admin',
    });
    expect(adminLogin.ok).toBe(true);
    if (adminLogin.ok) {
      expect(adminLogin.authCookieValue).toBe(server.adminCookie);
    }

    const allowlist = new EvccOriginAllowlist(null, [server.baseUrl]);
    const store = new EvccConnectionStore(null, allowlist, createMockCipher(true));
    await store.save({
      serverUrl: server.baseUrl,
      authMode: 'cookie',
      secret: server.adminCookie,
    });

    let hardwareUnlocked = false;
    const proxyBase = encodeEvccProxyBaseUrl(server.baseUrl, RENDERER_ORIGIN);
    const proxyFetch: typeof fetch = (input, init) => {
      const req = new Request(input, init);
      req.headers.set('origin', RENDERER_ORIGIN);
      return handleEvccProxyRequest(req, {
        allowlist,
        activeServerUrl: store.get()?.serverUrl ?? null,
        getActiveAuthHeaders: (origin) => store.getAuthHeadersForOrigin(origin),
        getActiveServerBasePath: (origin) => store.getBasePathnameForOrigin(origin),
        isHardwareControlUnlocked: () => hardwareUnlocked,
        rendererOrigin: RENDERER_ORIGIN,
      });
    };

    const snap = await fetchEvccLiveSnapshot(proxyBase, { fetchImpl: proxyFetch });
    expect(snap.pvPowerW).toBe(6420);
    expect(snap.gridPowerW).toBe(-1150);
    expect(snap.batterySoc).toBe(84);
    expect(snap.loadpoints[0]?.mode).toBe('pv');
    expect(snap.gridForecast).toHaveLength(2);
    expect(snap.sessions).toHaveLength(1);

    // Verify main process injected Cookie: auth=...
    expect(server.requests.some((r) => r.cookie === `auth=${server.adminCookie}`)).toBe(true);

    // FAIL-CLOSED HARDWARE LOCK: all charger/vehicle mutations MUST fail with 403 while locked!
    await expect(setLoadpointMode(proxyBase, 1, 'now', { fetchImpl: proxyFetch })).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(setLoadpointMaxCurrent(proxyBase, 1, 12, { fetchImpl: proxyFetch })).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(setVehicleMinSoc(proxyBase, 'ev_1', 30, { fetchImpl: proxyFetch })).rejects.toMatchObject({
      statusCode: 403,
    });

    // Unlock hardware control -> still blocks unconfirmed requests, out-of-range currents, and dangerous system endpoints!
    hardwareUnlocked = true;
    const unconfirmed = await proxyFetch(`${proxyBase}/api/loadpoints/1/mode/now`, { method: 'POST' });
    expect(unconfirmed.status).toBe(403);

    const unsafeCurrent = await proxyFetch(`${proxyBase}/api/loadpoints/1/maxcurrent/99`, {
      method: 'POST',
      headers: { [EVCC_USER_CONFIRMED_HEADER]: 'true' },
    });
    expect(unsafeCurrent.status).toBe(403);

    const systemShutdown = await proxyFetch(`${proxyBase}/api/system/shutdown`, {
      method: 'POST',
      headers: { [EVCC_USER_CONFIRMED_HEADER]: 'true' },
    });
    expect(systemShutdown.status).toBe(403);

    const dbReset = await proxyFetch(`${proxyBase}/api/db/reset`, {
      method: 'POST',
      headers: { [EVCC_USER_CONFIRMED_HEADER]: 'true' },
    });
    expect(dbReset.status).toBe(403);

    // Valid confirmed mutations succeed when unlocked!
    await setLoadpointMode(proxyBase, 1, 'now', { fetchImpl: proxyFetch });
    await setLoadpointMaxCurrent(proxyBase, 1, 10, { fetchImpl: proxyFetch });
    await setLoadpointLimitSoc(proxyBase, 1, 90, { fetchImpl: proxyFetch });
    await setVehicleMinSoc(proxyBase, 'ev_1', 25, { fetchImpl: proxyFetch });

    const after = await fetchEvccLiveSnapshot(proxyBase, { fetchImpl: proxyFetch });
    expect(after.loadpoints[0]?.mode).toBe('now');
    expect(after.loadpoints[0]?.maxCurrentA).toBe(10);
    expect(after.loadpoints[0]?.limitSoc).toBe(90);
  });

  it('blocks cross-origin redirect credential leaks and protects secrets with safeStorage', async () => {
    const evilServer = await startEvccTestServer();
    const mainServer = await startEvccTestServer({ redirectTarget: `${evilServer.baseUrl}/api/state` });
    servers.push(evilServer, mainServer);

    const allowlist = new EvccOriginAllowlist(null, [mainServer.baseUrl]);
    const store = new EvccConnectionStore(null, allowlist, createMockCipher(true));
    await store.save({ serverUrl: mainServer.baseUrl, authMode: 'api-key', secret: mainServer.apiKey });

    const proxyBase = encodeEvccProxyBaseUrl(mainServer.baseUrl, RENDERER_ORIGIN);
    const redirectRes = await handleEvccProxyRequest(
      new Request(`${proxyBase}/api/state?redirect=1`, { headers: { origin: RENDERER_ORIGIN } }),
      {
        allowlist,
        activeServerUrl: store.get()?.serverUrl ?? null,
        getActiveAuthHeaders: (origin) => store.getAuthHeadersForOrigin(origin),
        getActiveServerBasePath: (origin) => store.getBasePathnameForOrigin(origin),
        isHardwareControlUnlocked: () => false,
        rendererOrigin: RENDERER_ORIGIN,
      },
    );
    expect(redirectRes.status).toBe(403);
    expect(evilServer.requests).toHaveLength(0);

    // safeStorage encryption + legacy plaintext purge
    const dir = await mkdtemp(path.join(tmpdir(), 'evcc-store-'));
    tempDirs.push(dir);
    const connFile = path.join(dir, 'connection.json');
    const allowFile = path.join(dir, 'allowlist.json');
    const diskAllow = new EvccOriginAllowlist(allowFile);
    const diskStore = new EvccConnectionStore(connFile, diskAllow, createMockCipher(true));
    await diskStore.save({
      serverUrl: 'http://127.0.0.1:7070',
      authMode: 'api-key',
      secret: 'evcc_secret_top',
    });
    const rawDisk = await readFile(connFile, 'utf8');
    expect(rawDisk).not.toContain('evcc_secret_top');
    expect(rawDisk).toContain('secretEncrypted');

    await writeFile(
      connFile,
      JSON.stringify({ serverUrl: 'http://127.0.0.1:7070', authMode: 'api-key', secret: 'plain_evcc' }),
      'utf8',
    );
    const reloaded = new EvccConnectionStore(connFile, diskAllow, createMockCipher(true));
    expect(await reloaded.load()).toBeNull();
    expect(reloaded.getReconnectHint()?.reason).toBe('legacy-plaintext-purged');
    expect(await readFile(connFile, 'utf8')).not.toContain('plain_evcc');
  });

  it('supports evcc 0.3xx smart charge mode, effectiveLimitSoc fallback when limitSoc is 0, and db:* vehicle identifiers', async () => {
    const server = await startEvccTestServer();
    servers.push(server);

    const allowlist = new EvccOriginAllowlist(null, [server.baseUrl]);
    const store = new EvccConnectionStore(null, allowlist, createMockCipher(true));
    await store.save({ serverUrl: server.baseUrl, authMode: 'none' });

    const proxyBase = encodeEvccProxyBaseUrl(server.baseUrl, RENDERER_ORIGIN);
    const proxyFetch: typeof fetch = (input, init) => {
      const req = new Request(input, init);
      req.headers.set('origin', RENDERER_ORIGIN);
      return handleEvccProxyRequest(req, {
        allowlist,
        activeServerUrl: store.get()?.serverUrl ?? null,
        getActiveAuthHeaders: (origin) => store.getAuthHeadersForOrigin(origin),
        getActiveServerBasePath: (origin) => store.getBasePathnameForOrigin(origin),
        isHardwareControlUnlocked: () => true,
        rendererOrigin: RENDERER_ORIGIN,
      });
    };

    // Setting mode to smart must succeed through proxy and parse as 'smart' (not coerced to 'off')
    await setLoadpointMode(proxyBase, 1, 'smart', { fetchImpl: proxyFetch });
    const afterSmart = await fetchEvccLiveSnapshot(proxyBase, { fetchImpl: proxyFetch });
    expect(afterSmart.loadpoints[0]?.mode).toBe('smart');

    // Colon-delimited evcc 0.3xx DB vehicle IDs (e.g. db:16) must pass proxy validation
    await expect(setVehicleMinSoc(proxyBase, 'db:16', 35, { fetchImpl: proxyFetch })).resolves.toEqual({
      result: 35,
    });

    // When limitSoc is 0 (unset), parser must fall back to effectiveLimitSoc rather than reporting 0%
    const customFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith('/api/state')) {
        return Response.json({
          siteTitle: 'Demo Mode',
          version: '0.321.1',
          currency: 'EUR',
          pvPower: 326,
          grid: { power: 0 },
          homePower: 447,
          battery: { power: 1405, soc: 72.5 },
          loadpoints: [
            {
              title: 'Carport',
              mode: 'smart',
              connected: true,
              charging: false,
              limitSoc: 0,
              effectiveLimitSoc: 90,
              vehicleName: 'db:16',
              vehicleTitle: 'blue e-Golf',
            },
          ],
        });
      }
      if (url.endsWith('/api/tariff/grid')) return Response.json({ rates: [] });
      return Response.json([]);
    };

    const parsed = await fetchEvccLiveSnapshot(proxyBase, { fetchImpl: customFetch });
    expect(parsed.loadpoints[0]?.mode).toBe('smart');
    expect(parsed.loadpoints[0]?.limitSoc).toBe(90);
    expect(parsed.loadpoints[0]?.vehicleName).toBe('db:16');
  });
});
