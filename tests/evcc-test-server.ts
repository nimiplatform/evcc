import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface EvccTestServerHandle {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly adminCookie: string;
  readonly requests: Array<{
    readonly method: string;
    readonly url: string;
    readonly authorization: string | undefined;
    readonly cookie: string | undefined;
  }>;
  readonly close: () => Promise<void>;
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function startEvccTestServer(options: {
  readonly apiKey?: string;
  readonly adminPassword?: string;
  readonly redirectTarget?: string;
} = {}): Promise<EvccTestServerHandle> {
  const apiKey = options.apiKey ?? 'evcc_bearer_key_7070';
  const adminPassword = options.adminPassword ?? 'solar-admin';
  const adminCookie = 'evcc_jwt_session_token_abc';
  const requests: EvccTestServerHandle['requests'] = [];

  const loadpoints: Array<Record<string, unknown>> = [
    {
      title: 'Garage Wallbox',
      mode: 'pv',
      connected: true,
      charging: true,
      chargePower: 4140,
      chargedEnergy: 12400,
      phasesActive: 3,
      phasesConfigured: 3,
      minCurrent: 6,
      maxCurrent: 16,
      limitSoc: 80,
      vehicleName: 'ev_1',
      vehicleTitle: 'Ioniq 5',
      vehicleSoc: 62,
      vehicleRange: 295,
    },
  ];

  const sendJson = (res: ServerResponse, status: number, payload: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };

  const server: Server = createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const urlStr = req.url ?? '/';
    const parsed = new URL(urlStr, 'http://127.0.0.1');
    const body = method !== 'GET' && method !== 'HEAD' ? await readJsonBody(req) : undefined;
    requests.push({
      method,
      url: urlStr,
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
    });

    if (parsed.pathname === '/api/state' && parsed.searchParams.get('redirect') === '1' && options.redirectTarget) {
      res.writeHead(302, { location: options.redirectTarget });
      res.end();
      return;
    }

    if (method === 'POST' && parsed.pathname === '/api/auth/login') {
      const rec = (body ?? {}) as Record<string, unknown>;
      if (rec.password === adminPassword) {
        res.writeHead(200, {
          'content-type': 'application/json',
          'set-cookie': `auth=${adminCookie}; Path=/; HttpOnly; SameSite=Strict`,
        });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      return sendJson(res, 401, { error: 'Invalid password' });
    }

    if (method === 'GET' && parsed.pathname === '/api/state') {
      return sendJson(res, 200, {
        siteTitle: 'Alpine Solar HEMS',
        version: '0.214.0',
        currency: 'EUR',
        pvPower: 6420,
        grid: { power: -1150 },
        homePower: 1130,
        battery: { power: 0, soc: 84 },
        batteryMode: 'normal',
        tariffGrid: 0.241,
        tariffFeedIn: 0.082,
        tariffCo2: 190,
        loadpoints,
      });
    }

    if (method === 'GET' && parsed.pathname === '/api/tariff/grid') {
      return sendJson(res, 200, {
        rates: [
          { start: '2026-12-23T12:00:00Z', end: '2026-12-23T13:00:00Z', value: 0.19 },
          { start: '2026-12-23T13:00:00Z', end: '2026-12-23T14:00:00Z', value: 0.17 },
        ],
      });
    }

    if (method === 'GET' && parsed.pathname === '/api/sessions') {
      return sendJson(res, 200, [
        {
          id: 1,
          created: '2026-12-22T10:00:00Z',
          finished: '2026-12-22T13:00:00Z',
          loadpoint: 'Garage Wallbox',
          vehicle: 'Ioniq 5',
          chargedEnergy: 18.4,
          solarPercentage: 92,
          price: 1.54,
          co2PerKWh: 34,
        },
      ]);
    }

    const modeMatch = parsed.pathname.match(/^\/api\/loadpoints\/(\d+)\/mode\/(off|now|minpv|pv|smart)$/);
    if (method === 'POST' && modeMatch) {
      const lp = loadpoints[Number(modeMatch[1]) - 1];
      if (!lp) return sendJson(res, 404, { error: 'Loadpoint not found' });
      lp.mode = modeMatch[2];
      return sendJson(res, 200, { result: lp.mode });
    }

    const currMatch = parsed.pathname.match(/^\/api\/loadpoints\/(\d+)\/(mincurrent|maxcurrent)\/(\d+)$/);
    if (method === 'POST' && currMatch) {
      const lp = loadpoints[Number(currMatch[1]) - 1];
      if (!lp) return sendJson(res, 404, { error: 'Loadpoint not found' });
      if (currMatch[2] === 'maxcurrent') lp.maxCurrent = Number(currMatch[3]);
      else lp.minCurrent = Number(currMatch[3]);
      return sendJson(res, 200, { result: Number(currMatch[3]) });
    }

    const socMatch = parsed.pathname.match(/^\/api\/loadpoints\/(\d+)\/limitsoc\/(\d+)$/);
    if (method === 'POST' && socMatch) {
      const lp = loadpoints[Number(socMatch[1]) - 1];
      if (!lp) return sendJson(res, 404, { error: 'Loadpoint not found' });
      lp.limitSoc = Number(socMatch[2]);
      return sendJson(res, 200, { result: lp.limitSoc });
    }

    const minSocMatch = parsed.pathname.match(/^\/api\/vehicles\/([^/]+)\/minsoc\/(\d+)$/);
    if (method === 'POST' && minSocMatch) {
      return sendJson(res, 200, { result: Number(minSocMatch[2]) });
    }

    sendJson(res, 404, { error: `Unhandled ${method} ${parsed.pathname}` });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind evcc test server.');

  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    apiKey,
    adminCookie,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}
