import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const EVCC_PROXY_PREFIX = '/_evcc_proxy';
export const EVCC_USER_CONFIRMED_HEADER = 'x-evcc-user-confirmed';
export const DEFAULT_EVCC_URL = 'http://127.0.0.1:7070';

const MAX_REDIRECT_HOPS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST']);

const CREDENTIAL_REQUEST_HEADERS = ['authorization', 'cookie', 'x-api-key'] as const;
const METHOD_OVERRIDE_HEADERS = [
  'x-http-method-override',
  'x-http-method',
  'x-method-override',
] as const;
const METHOD_OVERRIDE_QUERY_KEYS = new Set(['_method', 'method']);

const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'cache-control',
  'content-type',
  'if-modified-since',
  'if-none-match',
] as const;

const CREDENTIAL_QUERY_KEYS = new Set([
  'access_token',
  'api_key',
  'apikey',
  'auth',
  'key',
  'password',
  'secret',
  'session',
  'token',
]);

const STRIPPED_RESPONSE_HEADERS = new Set([
  'clear-site-data',
  'connection',
  'content-security-policy',
  'content-security-policy-report-only',
  'keep-alive',
  'location',
  'proxy-authenticate',
  'proxy-authorization',
  'set-cookie',
  'set-cookie2',
  'strict-transport-security',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-frame-options',
]);

const BLOCKED_METADATA_HOSTS = new Set([
  '0.0.0.0',
  '100.100.100.200',
  '169.254.169.254',
  '169.254.170.2',
  '::',
  '[::]',
  '[::ffff:169.254.169.254]',
  '[::ffff:a9fe:a9fe]',
  '[::ffff:a9fe:aa02]',
  '[fd00:ec2::254]',
  'fd00:ec2::254',
  'instance-data',
  'metadata',
  'metadata.google.internal',
  'evcc.invalid',
]);

const ALLOWED_TARIFF_TYPES = new Set(['grid', 'feedin', 'co2', 'solar', 'planner']);
const ALLOWED_CHARGE_MODES = new Set(['off', 'now', 'minpv', 'pv', 'smart']);
const ALLOWED_BATTERY_MODES = new Set(['normal', 'hold', 'holddischarge', 'charge']);
const ALLOWED_PHASES = new Set(['0', '1', '3']);
const PERMANENTLY_FORBIDDEN_API_ROOTS = new Set(['system', 'db', 'config', 'settings', 'session']);

export type EvccAuthMode = 'none' | 'api-key' | 'cookie';

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  if (!normalized) return true;
  if (BLOCKED_METADATA_HOSTS.has(normalized)) return true;
  if (normalized.endsWith('.invalid')) return true;
  if (normalized.startsWith('169.254.')) return true;
  if (
    normalized.startsWith('[fe80:') ||
    normalized.startsWith('fe80:') ||
    normalized.startsWith('[::ffff:a9fe:')
  ) {
    return true;
  }
  return false;
}

async function writeFileAtomic(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { mode: 0o700, recursive: true });
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
  const tempPath = `${filePath}.tmp-${suffix}`;
  try {
    await writeFile(tempPath, content, { encoding: 'utf8', mode: 0o600 });
    await rename(tempPath, filePath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export class EvccProxyValidationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'EvccProxyValidationError';
    this.statusCode = statusCode;
  }
}

export interface EvccSecretCipher {
  readonly isAvailable: () => boolean;
  readonly encrypt: (plaintext: string) => string;
  readonly decrypt: (ciphertext: string) => string;
}

export type EvccReconnectReason =
  | 'legacy-plaintext-purged'
  | 'encryption-unavailable'
  | 'session-only-reconnect';

export interface EvccReconnectHint {
  readonly serverUrl: string;
  readonly label: string;
  readonly authMode: EvccAuthMode;
  readonly reason: EvccReconnectReason;
}

export interface EvccConnectionProfile {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly authMode: EvccAuthMode;
  readonly secret: string | null;
  readonly label: string;
  readonly updatedAt: string;
  readonly sessionOnly: boolean;
}

export interface EvccPublicConnectionProfile {
  readonly serverUrl: string;
  readonly serverOrigin: string;
  readonly authMode: EvccAuthMode;
  readonly label: string;
  readonly hasSecret: boolean;
  readonly updatedAt: string;
  readonly sessionOnly: boolean;
}

export interface EvccConnectionTestResult {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly serverUrl?: string;
  readonly serverOrigin?: string;
  readonly siteTitle?: string;
  readonly version?: string;
  readonly loadpointCount?: number;
  readonly error?: string;
}

export interface ParsedEvccProxyTarget {
  readonly targetOrigin: string;
  readonly targetUrl: URL;
  readonly canonicalPathSegments: readonly string[];
  readonly canonicalPathname: string;
  readonly rawRestPathname: string;
}

export interface EvccProxyHandlerOptions {
  readonly allowlist: EvccOriginAllowlist;
  readonly activeServerUrl?: string | null;
  readonly getActiveAuthHeaders?: (origin: string) => Record<string, string> | null;
  readonly getActiveServerBasePath?: (origin: string) => string | null;
  /** Defaults strictly to `false` (fail-closed Read-Only Telemetry Mode). */
  readonly isHardwareControlUnlocked?: () => boolean;
  readonly fetchImpl?: typeof fetch;
  readonly rendererOrigin: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export function isEvccProxyPathname(pathname: string): boolean {
  return pathname === EVCC_PROXY_PREFIX || pathname.startsWith(`${EVCC_PROXY_PREFIX}/`);
}

export function parseCanonicalPathSegments(rawPathname: string): readonly string[] {
  if (typeof rawPathname !== 'string' || hasControlChars(rawPathname)) {
    throw new EvccProxyValidationError('Proxy target path contains control characters.', 400);
  }
  if (rawPathname.includes('\\')) {
    throw new EvccProxyValidationError('Proxy target path contains forbidden characters.', 400);
  }
  const trimmedStart = rawPathname.startsWith('/') ? rawPathname.slice(1) : rawPathname;
  if (trimmedStart === '') return [];
  const rawSegments = trimmedStart.split('/');
  const canonical: string[] = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    const rawSegment = rawSegments[i] ?? '';
    if (rawSegment === '') {
      if (i === rawSegments.length - 1) continue;
      throw new EvccProxyValidationError('Proxy target path contains empty segments.', 400);
    }
    if (/%2f|%5c|%00/iu.test(rawSegment)) {
      throw new EvccProxyValidationError('Encoded separators or NUL bytes are forbidden.', 400);
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment);
    } catch {
      throw new EvccProxyValidationError('Invalid percent-encoding in target path.', 400);
    }
    if (
      decoded.includes('\0') ||
      hasControlChars(decoded) ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded === '.' ||
      decoded === '..' ||
      /%2f|%5c|%00|%2e/iu.test(decoded)
    ) {
      throw new EvccProxyValidationError('Path traversal or control characters are forbidden.', 400);
    }
    canonical.push(decoded);
  }
  return canonical;
}

function buildCanonicalPathname(segments: readonly string[]): string {
  if (segments.length === 0) return '/';
  return `/${segments.map((s) => encodeURIComponent(s)).join('/')}`;
}

export function validateEvccServerOrigin(rawUrl: string): string {
  if (typeof rawUrl !== 'string') {
    throw new EvccProxyValidationError('evcc server URL must be a string.');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048 || hasControlChars(trimmed)) {
    throw new EvccProxyValidationError('evcc server URL is empty or invalid.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new EvccProxyValidationError('evcc server URL must be a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new EvccProxyValidationError('Only http:// and https:// evcc URLs are allowed.');
  }
  if (parsed.username || parsed.password) {
    throw new EvccProxyValidationError('evcc server URL must not embed credentials.');
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new EvccProxyValidationError(`Host "${parsed.hostname}" is blocked by security policy.`, 403);
  }
  if (isEvccProxyPathname(parsed.pathname)) {
    throw new EvccProxyValidationError('evcc server URL cannot target the local proxy path.');
  }
  return parsed.origin;
}

export function normalizeEvccServerUrl(rawUrl: string): string {
  const origin = validateEvccServerOrigin(rawUrl);
  const parsed = new URL(rawUrl.trim());
  if (parsed.search || parsed.hash) {
    throw new EvccProxyValidationError('evcc server URL must not contain query parameters or hash fragments.');
  }
  const canonicalSegments = parseCanonicalPathSegments(parsed.pathname);
  const subpath = canonicalSegments.length > 0 ? buildCanonicalPathname(canonicalSegments) : '';
  return `${origin}${subpath}`;
}

export function validateOptionalEvccSecret(rawSecret: unknown): string | null {
  if (rawSecret === undefined || rawSecret === null) return null;
  if (typeof rawSecret !== 'string') {
    throw new EvccProxyValidationError('evcc credential must be a string.');
  }
  const trimmed = rawSecret.trim();
  if (!trimmed) return null;
  if (trimmed.length > 4096 || hasControlChars(trimmed)) {
    throw new EvccProxyValidationError('evcc credential contains invalid characters.');
  }
  return trimmed;
}

export function toPublicConnectionProfile(profile: EvccConnectionProfile): EvccPublicConnectionProfile {
  return {
    serverUrl: profile.serverUrl,
    serverOrigin: profile.serverOrigin,
    authMode: profile.authMode,
    label: profile.label,
    hasSecret: Boolean(profile.secret),
    updatedAt: profile.updatedAt,
    sessionOnly: profile.sessionOnly,
  };
}

export class EvccOriginAllowlist {
  private readonly origins = new Set<string>();
  private readonly storageFilePath: string | null;

  constructor(storageFilePath: string | null = null, initialUrls: readonly string[] = []) {
    this.storageFilePath = storageFilePath;
    for (const rawUrl of initialUrls) {
      try {
        this.origins.add(validateEvccServerOrigin(rawUrl));
      } catch {
        // Ignore invalid initial entries.
      }
    }
  }

  isAllowed(origin: string): boolean {
    try {
      return this.origins.has(validateEvccServerOrigin(origin));
    } catch {
      return false;
    }
  }

  list(): readonly string[] {
    return [...this.origins].sort();
  }

  async load(): Promise<void> {
    if (!this.storageFilePath) return;
    try {
      const raw = await readFile(this.storageFilePath, 'utf8');
      const parsed = JSON.parse(raw) as { origins?: unknown };
      this.origins.clear();
      if (Array.isArray(parsed?.origins)) {
        for (const item of parsed.origins) {
          if (typeof item === 'string') {
            try {
              this.origins.add(validateEvccServerOrigin(item));
            } catch {
              // Skip invalid entries.
            }
          }
        }
      }
    } catch {
      this.origins.clear();
    }
  }

  async syncOrigins(rawUrls: readonly string[]): Promise<readonly string[]> {
    const next = new Set<string>();
    for (const item of rawUrls) {
      if (typeof item === 'string' && item.trim()) next.add(validateEvccServerOrigin(item));
    }
    this.origins.clear();
    for (const origin of next) this.origins.add(origin);
    await this.persist();
    return this.list();
  }

  async clear(): Promise<void> {
    this.origins.clear();
    if (this.storageFilePath) await rm(this.storageFilePath, { force: true }).catch(() => undefined);
  }

  private async persist(): Promise<void> {
    if (!this.storageFilePath) return;
    await writeFileAtomic(this.storageFilePath, `${JSON.stringify({ origins: this.list() }, null, 2)}\n`);
  }
}

interface StoredConnectionFilePayload {
  readonly serverUrl?: unknown;
  readonly serverOrigin?: unknown;
  readonly authMode?: unknown;
  readonly label?: unknown;
  readonly secret?: unknown;
  readonly secretEncrypted?: unknown;
  readonly updatedAt?: unknown;
}

export class EvccConnectionStore {
  private profile: EvccConnectionProfile | null = null;
  private reconnectHint: EvccReconnectHint | null = null;
  private readonly storageFilePath: string | null;
  private readonly allowlist: EvccOriginAllowlist;
  private readonly cipher?: EvccSecretCipher;

  constructor(
    storageFilePath: string | null,
    allowlist: EvccOriginAllowlist,
    cipher?: EvccSecretCipher,
  ) {
    this.storageFilePath = storageFilePath;
    this.allowlist = allowlist;
    this.cipher = cipher;
  }

  private async writeDiskPayload(payload: Record<string, unknown>): Promise<void> {
    if (!this.storageFilePath) return;
    await writeFileAtomic(this.storageFilePath, `${JSON.stringify(payload, null, 2)}\n`);
  }

  async load(): Promise<EvccConnectionProfile | null> {
    if (!this.storageFilePath) {
      await this.allowlist.syncOrigins(this.profile ? [this.profile.serverOrigin] : []);
      return this.profile;
    }

    let raw: string;
    try {
      raw = await readFile(this.storageFilePath, 'utf8');
    } catch {
      this.profile = null;
      this.reconnectHint = null;
      await this.allowlist.syncOrigins([]);
      return null;
    }

    try {
      const parsed = JSON.parse(raw) as StoredConnectionFilePayload | null;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Invalid evcc connection payload.');
      }
      const serverUrl = normalizeEvccServerUrl(typeof parsed.serverUrl === 'string' ? parsed.serverUrl : '');
      const serverOrigin = new URL(serverUrl).origin;
      const authMode: EvccAuthMode =
        parsed.authMode === 'api-key' || parsed.authMode === 'cookie' ? parsed.authMode : 'none';
      const rawLabel = typeof parsed.label === 'string' ? parsed.label.trim() : '';
      const label = rawLabel && !hasControlChars(rawLabel) ? rawLabel.slice(0, 80) : new URL(serverUrl).host;
      const updatedAt =
        typeof parsed.updatedAt === 'string' && parsed.updatedAt.trim()
          ? parsed.updatedAt.trim()
          : new Date().toISOString();

      const hasLegacyPlaintext = typeof parsed.secret === 'string' && parsed.secret.trim().length > 0;
      const hasEncryptedField =
        typeof parsed.secretEncrypted === 'string' && parsed.secretEncrypted.trim().length > 0;

      if (authMode === 'none' && !hasLegacyPlaintext && !hasEncryptedField) {
        this.profile = { serverUrl, serverOrigin, authMode: 'none', secret: null, label, updatedAt, sessionOnly: false };
        this.reconnectHint = null;
        await this.allowlist.syncOrigins([serverOrigin]);
        return this.profile;
      }

      let secret: string | null = null;
      if (hasEncryptedField && this.cipher?.isAvailable()) {
        try {
          secret = validateOptionalEvccSecret(this.cipher.decrypt((parsed.secretEncrypted as string).trim()));
        } catch {
          secret = null;
        }
      }

      if (secret) {
        if (hasLegacyPlaintext || 'secret' in parsed) {
          await this.writeDiskPayload({
            serverUrl,
            serverOrigin,
            authMode,
            label,
            secretEncrypted: (parsed.secretEncrypted as string).trim(),
            updatedAt,
          });
        }
        this.profile = { serverUrl, serverOrigin, authMode, secret, label, updatedAt, sessionOnly: false };
        this.reconnectHint = null;
        await this.allowlist.syncOrigins([serverOrigin]);
        return this.profile;
      }

      this.profile = null;
      if (hasLegacyPlaintext || 'secret' in parsed) {
        await this.writeDiskPayload({ serverUrl, serverOrigin, authMode, label, updatedAt });
        this.reconnectHint = { serverUrl, label, authMode, reason: 'legacy-plaintext-purged' };
      } else if (hasEncryptedField) {
        this.reconnectHint = { serverUrl, label, authMode, reason: 'encryption-unavailable' };
      } else {
        this.reconnectHint = { serverUrl, label, authMode, reason: 'session-only-reconnect' };
      }
      await this.allowlist.syncOrigins([]);
      return null;
    } catch {
      if (raw.includes('secret')) {
        await rm(this.storageFilePath, { force: true }).catch(() => undefined);
      }
      this.profile = null;
      this.reconnectHint = null;
      await this.allowlist.syncOrigins([]);
      return null;
    }
  }

  get(): EvccConnectionProfile | null {
    return this.profile;
  }

  getPublicProfile(): EvccPublicConnectionProfile | null {
    return this.profile ? toPublicConnectionProfile(this.profile) : null;
  }

  getReconnectHint(): EvccReconnectHint | null {
    return this.reconnectHint;
  }

  getBasePathnameForOrigin(origin: string): string | null {
    if (!this.profile) return null;
    try {
      if (validateEvccServerOrigin(origin) !== this.profile.serverOrigin) return null;
      return new URL(this.profile.serverUrl).pathname;
    } catch {
      return null;
    }
  }

  getAuthHeadersForOrigin(origin: string): Record<string, string> | null {
    if (!this.profile) return null;
    try {
      if (validateEvccServerOrigin(origin) !== this.profile.serverOrigin) return null;
    } catch {
      return null;
    }
    if (this.profile.authMode === 'api-key' && this.profile.secret) {
      return { authorization: `Bearer ${this.profile.secret}` };
    }
    if (this.profile.authMode === 'cookie' && this.profile.secret) {
      return { cookie: `auth=${this.profile.secret}` };
    }
    return {};
  }

  async save(input: {
    readonly serverUrl: string;
    readonly authMode?: EvccAuthMode;
    readonly secret?: string | null;
    readonly label?: string;
  }): Promise<EvccConnectionProfile> {
    const serverUrl = normalizeEvccServerUrl(input.serverUrl);
    const serverOrigin = new URL(serverUrl).origin;
    const secret = validateOptionalEvccSecret(input.secret);
    const authMode: EvccAuthMode = secret
      ? input.authMode === 'cookie'
        ? 'cookie'
        : 'api-key'
      : 'none';
    const rawLabel = typeof input.label === 'string' ? input.label.trim() : '';
    const label = rawLabel && !hasControlChars(rawLabel) ? rawLabel.slice(0, 80) : new URL(serverUrl).host;

    let encrypted: string | null = null;
    if (secret && this.cipher?.isAvailable()) {
      try {
        const candidate = this.cipher.encrypt(secret);
        if (typeof candidate === 'string' && candidate.trim()) encrypted = candidate.trim();
      } catch {
        encrypted = null;
      }
    }
    const sessionOnly = Boolean(secret) && encrypted === null;

    const next: EvccConnectionProfile = {
      serverUrl,
      serverOrigin,
      authMode,
      secret,
      label,
      updatedAt: new Date().toISOString(),
      sessionOnly,
    };

    this.profile = next;
    this.reconnectHint = null;
    try {
      if (this.storageFilePath) {
        await this.writeDiskPayload({
          serverUrl: next.serverUrl,
          serverOrigin: next.serverOrigin,
          authMode: next.authMode,
          label: next.label,
          ...(encrypted ? { secretEncrypted: encrypted } : {}),
          updatedAt: next.updatedAt,
        });
      }
      await this.allowlist.syncOrigins([serverOrigin]);
    } catch (error) {
      this.profile = null;
      await this.allowlist.clear().catch(() => undefined);
      throw error;
    }
    return next;
  }

  async clear(): Promise<void> {
    this.profile = null;
    this.reconnectHint = null;
    await this.allowlist.clear();
    if (this.storageFilePath) await rm(this.storageFilePath, { force: true }).catch(() => undefined);
  }
}

export function encodeEvccProxyBaseUrl(rawServerUrl: string, proxyOrigin: string): string {
  const trimmed = rawServerUrl.trim();
  const normalizedProxyOrigin = new URL(proxyOrigin).origin;
  const existingPrefix = `${normalizedProxyOrigin}${EVCC_PROXY_PREFIX}/`;
  if (trimmed.startsWith(existingPrefix)) return trimmed.replace(/\/+$/u, '');

  const normalizedServerUrl = normalizeEvccServerUrl(trimmed);
  const parsed = new URL(normalizedServerUrl);
  const scheme = parsed.protocol === 'https:' ? 'https' : 'http';
  const hostSegment = parsed.hostname.includes(':') ? encodeURIComponent(parsed.host) : parsed.host;
  const cleanSubpath = parsed.pathname.replace(/\/+$/u, '');
  const subpath = cleanSubpath === '/' ? '' : cleanSubpath;
  return `${normalizedProxyOrigin}${EVCC_PROXY_PREFIX}/${scheme}/${hostSegment}${subpath}`;
}

export function parseEvccProxyRequestUrl(
  requestUrl: URL,
  activeServerUrl?: string | null,
): ParsedEvccProxyTarget {
  if (hasControlChars(requestUrl.href)) {
    throw new EvccProxyValidationError('Proxy request URL contains control characters.');
  }
  const prefixWithSlash = `${EVCC_PROXY_PREFIX}/`;
  if (!requestUrl.pathname.startsWith(prefixWithSlash)) {
    throw new EvccProxyValidationError('Invalid evcc proxy path prefix.');
  }
  const remainder = requestUrl.pathname.slice(prefixWithSlash.length);

  if (remainder.startsWith('api/')) {
    if (!activeServerUrl) {
      throw new EvccProxyValidationError('No evcc server is currently configured.', 403);
    }
    const normalizedBase = normalizeEvccServerUrl(activeServerUrl);
    const baseParsed = new URL(normalizedBase);
    const baseSegments = parseCanonicalPathSegments(baseParsed.pathname);
    const rawRestPathname = `/${remainder}`;
    const restSegments = parseCanonicalPathSegments(rawRestPathname);
    const canonicalPathSegments = [...baseSegments, ...restSegments];
    const canonicalPathname = buildCanonicalPathname(canonicalPathSegments);
    const targetUrl = new URL(baseParsed.origin);
    targetUrl.pathname = canonicalPathname;
    targetUrl.search = requestUrl.search;
    return {
      targetOrigin: baseParsed.origin,
      targetUrl,
      canonicalPathSegments,
      canonicalPathname,
      rawRestPathname:
        baseSegments.length > 0 ? `${buildCanonicalPathname(baseSegments)}${rawRestPathname}` : rawRestPathname,
    };
  }

  const segments = remainder.split('/');
  const schemeSegment = segments[0] ?? '';
  const rawHostSegment = segments[1] ?? '';
  if (schemeSegment !== 'http' && schemeSegment !== 'https') {
    throw new EvccProxyValidationError('Proxy scheme segment must be http or https.');
  }
  if (!rawHostSegment) throw new EvccProxyValidationError('Proxy host segment is missing.');
  let decodedHost: string;
  try {
    decodedHost = decodeURIComponent(rawHostSegment);
  } catch {
    throw new EvccProxyValidationError('Proxy host segment has invalid percent-encoding.');
  }
  if (!decodedHost || hasControlChars(decodedHost) || /[\\/?#@\s]/u.test(decodedHost)) {
    throw new EvccProxyValidationError('Proxy host segment contains forbidden characters.');
  }
  let candidateBase: URL;
  try {
    candidateBase = new URL(`${schemeSegment}://${decodedHost}`);
  } catch {
    throw new EvccProxyValidationError('Proxy host is not a valid origin.');
  }
  if (candidateBase.host.toLowerCase() !== decodedHost.toLowerCase() || candidateBase.pathname !== '/') {
    throw new EvccProxyValidationError('Proxy host failed canonical verification.');
  }

  const targetOrigin = validateEvccServerOrigin(candidateBase.origin);
  const restSegments = segments.slice(2);
  const rawRestPathname = restSegments.length > 0 ? `/${restSegments.join('/')}` : '/';
  const canonicalPathSegments = parseCanonicalPathSegments(rawRestPathname);
  const canonicalPathname = buildCanonicalPathname(canonicalPathSegments);
  const targetUrl = new URL(targetOrigin);
  targetUrl.pathname = canonicalPathname;
  targetUrl.search = requestUrl.search;
  if (targetUrl.origin !== targetOrigin) {
    throw new EvccProxyValidationError('Resolved target URL escaped target origin.', 403);
  }
  return { targetOrigin, targetUrl, canonicalPathSegments, canonicalPathname, rawRestPathname };
}

function assertNoMethodOverrideSmuggling(headers: Headers, url: URL): void {
  for (const headerName of METHOD_OVERRIDE_HEADERS) {
    if (headers.has(headerName)) {
      throw new EvccProxyValidationError(
        `HTTP method override header "${headerName}" is forbidden by hardware safety policy.`,
        403,
      );
    }
  }
  for (const key of url.searchParams.keys()) {
    if (METHOD_OVERRIDE_QUERY_KEYS.has(key.trim().toLowerCase())) {
      throw new EvccProxyValidationError(
        `HTTP method override query parameter "${key}" is forbidden by hardware safety policy.`,
        403,
      );
    }
  }
}

function parseIntInRange(raw: string, min: number, max: number): number | null {
  if (!/^\d+$/u.test(raw)) return null;
  const val = Number(raw);
  if (!Number.isSafeInteger(val) || val < min || val > max) return null;
  return val;
}

/**
 * Enforces evcc Companion's strict fail-closed hardware safety policy:
 * - Always permits read-only telemetry: `GET /api/state`, `/api/sessions`, `/api/auth/status`,
 *   `/api/tariff/{grid|feedin|co2|solar|planner}`, `/api/loadpoints/{id}/plan`.
 * - PERMANENTLY blocks destructive/admin endpoints (`/api/system/*`, `/api/db/*`, `/api/config/*`,
 *   `/api/settings/*`, `/api/auth/password`, `DELETE /api/session/*`).
 * - **FAIL-CLOSED HARDWARE LOCK**: Blocks ALL live charger/vehicle/battery write mutations
 *   (`POST /api/loadpoints/{id}/mode|mincurrent|maxcurrent|limitsoc|phases/*`,
 *   `POST /api/vehicles/{name}/minsoc/*`, `POST /api/batterymode/*`) with HTTP `403` by default
 *   unless BOTH `hardwareControlUnlocked === true` AND `x-evcc-user-confirmed: true` header is set
 *   AND all numeric/enum hardware parameters pass strict bounds checks!
 */
export function enforceEvccHardwareSafetyPolicy(
  method: string,
  rawOrCanonicalPathname: string,
  headers: Headers,
  options: {
    readonly configuredBasePathname?: string;
    readonly hardwareControlUnlocked: boolean;
  },
): void {
  const normalizedMethod = method.toUpperCase();
  const segments = parseCanonicalPathSegments(rawOrCanonicalPathname);
  const baseSegments = parseCanonicalPathSegments(options.configuredBasePathname ?? '/');

  const matchesBase =
    segments.length >= baseSegments.length && baseSegments.every((seg, i) => segments[i] === seg);
  if (!matchesBase) {
    throw new EvccProxyValidationError('Request path is outside the configured evcc server base path.', 403);
  }

  const rel = segments.slice(baseSegments.length);
  const [s0, s1, s2, s3, s4] = rel;
  const s1Lower = (s1 ?? '').toLowerCase();

  if (s0 !== 'api') {
    throw new EvccProxyValidationError(
      `Only evcc /api/* endpoints are permitted; blocked "${buildCanonicalPathname(rel)}".`,
      403,
    );
  }

  if (PERMANENTLY_FORBIDDEN_API_ROOTS.has(s1Lower)) {
    throw new EvccProxyValidationError(
      `evcc administrative endpoint "/api/${s1Lower}" is permanently blocked by hardware safety policy.`,
      403,
    );
  }

  if (normalizedMethod === 'GET' || normalizedMethod === 'HEAD') {
    const isState = rel.length === 2 && s1 === 'state';
    const isSessions = rel.length === 2 && s1 === 'sessions';
    const isAuthStatus = rel.length === 3 && s1 === 'auth' && s2 === 'status';
    const isTariff = rel.length === 3 && s1 === 'tariff' && Boolean(s2 && ALLOWED_TARIFF_TYPES.has(s2));
    const isLoadpointPlan =
      rel.length === 4 && s1 === 'loadpoints' && parseIntInRange(s2 ?? '', 1, 64) !== null && s3 === 'plan';

    if (isState || isSessions || isAuthStatus || isTariff || isLoadpointPlan) {
      return;
    }

    throw new EvccProxyValidationError(
      `evcc GET "${buildCanonicalPathname(rel)}" is not permitted by companion security policy.`,
      403,
    );
  }

  if (normalizedMethod === 'POST') {
    // Check if it is a recognized hardware control route
    let isValidHardwareMutation = false;

    if (rel.length === 5 && s1 === 'loadpoints' && parseIntInRange(s2 ?? '', 1, 64) !== null) {
      if (s3 === 'mode' && Boolean(s4 && ALLOWED_CHARGE_MODES.has(s4))) {
        isValidHardwareMutation = true;
      } else if ((s3 === 'mincurrent' || s3 === 'maxcurrent') && parseIntInRange(s4 ?? '', 6, 32) !== null) {
        isValidHardwareMutation = true;
      } else if (s3 === 'limitsoc' && parseIntInRange(s4 ?? '', 0, 100) !== null) {
        isValidHardwareMutation = true;
      } else if (s3 === 'phases' && Boolean(s4 && ALLOWED_PHASES.has(s4))) {
        isValidHardwareMutation = true;
      }
    } else if (
      rel.length === 5 &&
      s1 === 'vehicles' &&
      Boolean(s2) &&
      s3 === 'minsoc' &&
      parseIntInRange(s4 ?? '', 0, 100) !== null
    ) {
      isValidHardwareMutation = true;
    } else if (rel.length === 3 && s1 === 'batterymode' && Boolean(s2 && ALLOWED_BATTERY_MODES.has(s2))) {
      isValidHardwareMutation = true;
    }

    if (!isValidHardwareMutation) {
      throw new EvccProxyValidationError(
        `evcc POST "${buildCanonicalPathname(rel)}" is blocked or outside safe hardware bounds (mode/current 6-32A/soc 0-100%/phases 0|1|3).`,
        403,
      );
    }

    if (!options.hardwareControlUnlocked) {
      throw new EvccProxyValidationError(
        'Blocked by fail-closed hardware safety lock: live EV charger and inverter mutations are disabled in Read-Only Telemetry Mode.',
        403,
      );
    }

    if (headers.get(EVCC_USER_CONFIRMED_HEADER) !== 'true') {
      throw new EvccProxyValidationError(
        'Live EV charger mutation requires explicit user confirmation header.',
        403,
      );
    }

    return;
  }

  throw new EvccProxyValidationError(
    `HTTP method ${normalizedMethod} is not permitted by evcc hardware safety policy.`,
    405,
  );
}

function stripCrossOriginQueryCredentials(
  sourceUrl: URL,
  targetUrl: URL,
  activeSecrets: readonly string[],
): void {
  const keysToDelete = new Set<string>();
  for (const [key, value] of targetUrl.searchParams.entries()) {
    const lower = key.toLowerCase();
    const isKnown = CREDENTIAL_QUERY_KEYS.has(lower);
    const leaksSecret = activeSecrets.some((secret) => secret.length > 0 && value.includes(secret));
    const echoed = CREDENTIAL_QUERY_KEYS.has(lower) && sourceUrl.searchParams.getAll(key).includes(value);
    if (isKnown || leaksSecret || echoed) keysToDelete.add(key);
  }
  for (const key of keysToDelete) targetUrl.searchParams.delete(key);
}

export async function handleEvccProxyRequest(
  request: Request,
  options: EvccProxyHandlerOptions,
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const secFetchSite = request.headers.get('sec-fetch-site');
  const requestOrigin = request.headers.get('origin');
  if (secFetchSite === 'cross-site' || (requestOrigin !== null && requestOrigin !== options.rendererOrigin)) {
    return Response.json({ error: 'Cross-origin access to evcc proxy is forbidden.' }, { status: 403 });
  }

  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') return new Response(null, { status: 204 });
  if (!ALLOWED_METHODS.has(method)) {
    return Response.json({ error: `Unsupported HTTP method: ${method}` }, { status: 405 });
  }

  const requestUrl = new URL(request.url);
  try {
    assertNoMethodOverrideSmuggling(request.headers, requestUrl);
  } catch (error) {
    const status = error instanceof EvccProxyValidationError ? error.statusCode : 403;
    return Response.json({ error: error instanceof Error ? error.message : 'Forbidden request.' }, { status });
  }

  let parsedTarget: ParsedEvccProxyTarget;
  try {
    parsedTarget = parseEvccProxyRequestUrl(requestUrl, options.activeServerUrl);
  } catch (error) {
    const status = error instanceof EvccProxyValidationError ? error.statusCode : 400;
    return Response.json({ error: error instanceof Error ? error.message : 'Invalid proxy URL.' }, { status });
  }

  if (!options.allowlist.isAllowed(parsedTarget.targetOrigin)) {
    return Response.json({ error: 'Target evcc host origin is not authorized.' }, { status: 403 });
  }

  let configuredBasePathname = '/';
  if (options.activeServerUrl !== undefined) {
    if (!options.activeServerUrl) {
      return Response.json({ error: 'No evcc server is currently connected.' }, { status: 403 });
    }
    const parsedActive = new URL(normalizeEvccServerUrl(options.activeServerUrl));
    if (parsedActive.origin !== parsedTarget.targetOrigin) {
      return Response.json({ error: 'Target origin does not match active evcc host.' }, { status: 403 });
    }
    configuredBasePathname = parsedActive.pathname;
  } else if (options.getActiveServerBasePath) {
    const bp = options.getActiveServerBasePath(parsedTarget.targetOrigin);
    if (bp === null) {
      return Response.json({ error: 'Target origin does not match active evcc host.' }, { status: 403 });
    }
    configuredBasePathname = bp;
  }

  const hardwareControlUnlocked = options.isHardwareControlUnlocked?.() === true;
  try {
    enforceEvccHardwareSafetyPolicy(method, parsedTarget.rawRestPathname, request.headers, {
      configuredBasePathname,
      hardwareControlUnlocked,
    });
  } catch (error) {
    const status = error instanceof EvccProxyValidationError ? error.statusCode : 403;
    return Response.json({ error: error instanceof Error ? error.message : 'Blocked by safety policy.' }, { status });
  }

  const mainProcessAuthHeaders = options.getActiveAuthHeaders?.(parsedTarget.targetOrigin) ?? {};
  const forwardedHeaders = new Headers();
  for (const headerName of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(headerName);
    if (value && !hasControlChars(value)) forwardedHeaders.set(headerName, value);
  }
  forwardedHeaders.set('accept-encoding', 'identity');

  const activeSecrets: string[] = [];
  for (const [key, value] of Object.entries(mainProcessAuthHeaders)) {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed && !hasControlChars(trimmed)) {
      forwardedHeaders.set(key, trimmed);
      activeSecrets.push(trimmed.replace(/^Bearer\s+/iu, '').replace(/^auth=/iu, ''));
    }
  }

  const hasBody = method !== 'GET' && method !== 'HEAD';
  const bufferedBody = hasBody && request.body ? await request.arrayBuffer() : undefined;

  const signals: AbortSignal[] = [request.signal];
  if (options.signal) signals.push(options.signal);
  if (options.timeoutMs && options.timeoutMs > 0) signals.push(AbortSignal.timeout(options.timeoutMs));
  const combinedSignal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);

  let currentUrl = parsedTarget.targetUrl;
  let currentMethod = method;
  let currentBody = bufferedBody;
  let upstream: Response | undefined;

  try {
    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
      upstream = await fetchImpl(currentUrl, {
        headers: forwardedHeaders,
        method: currentMethod,
        ...(currentBody !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD'
          ? { body: currentBody }
          : {}),
        redirect: 'manual',
        signal: combinedSignal,
      });

      if (!REDIRECT_STATUSES.has(upstream.status)) break;

      const locationHeader = upstream.headers.get('location');
      void upstream.body?.cancel().catch(() => undefined);
      if (!locationHeader || hop === MAX_REDIRECT_HOPS) {
        return Response.json({ error: 'Upstream evcc returned an invalid or excessive redirect.' }, { status: 502 });
      }

      let nextUrl: URL;
      let rawNextPathname: string;
      try {
        nextUrl = new URL(locationHeader, currentUrl);
        validateEvccServerOrigin(nextUrl.origin);
        rawNextPathname = nextUrl.pathname;
        nextUrl.pathname = buildCanonicalPathname(parseCanonicalPathSegments(rawNextPathname));
      } catch (error) {
        const status = error instanceof EvccProxyValidationError ? error.statusCode : 403;
        return Response.json({ error: 'Upstream redirect target blocked by security policy.' }, { status });
      }

      if (!options.allowlist.isAllowed(nextUrl.origin)) {
        return Response.json({ error: 'Upstream redirect to an unconfigured origin is forbidden.' }, { status: 403 });
      }

      if (
        upstream.status === 303 ||
        ((upstream.status === 301 || upstream.status === 302) && currentMethod === 'POST')
      ) {
        currentMethod = 'GET';
        currentBody = undefined;
        forwardedHeaders.delete('content-type');
      }

      if (nextUrl.origin !== currentUrl.origin) {
        if (currentBody !== undefined || (currentMethod !== 'GET' && currentMethod !== 'HEAD')) {
          return Response.json({ error: 'Cross-origin redirect with body is forbidden.' }, { status: 403 });
        }
        for (const headerName of CREDENTIAL_REQUEST_HEADERS) forwardedHeaders.delete(headerName);
        stripCrossOriginQueryCredentials(currentUrl, nextUrl, activeSecrets);
      }

      try {
        assertNoMethodOverrideSmuggling(new Headers(), nextUrl);
        enforceEvccHardwareSafetyPolicy(currentMethod, rawNextPathname, request.headers, {
          configuredBasePathname: nextUrl.origin === parsedTarget.targetOrigin ? configuredBasePathname : '/',
          hardwareControlUnlocked,
        });
      } catch (error) {
        const status = error instanceof EvccProxyValidationError ? error.statusCode : 403;
        return Response.json(
          { error: error instanceof Error ? error.message : 'Redirect target blocked by policy.' },
          { status },
        );
      }
      currentUrl = nextUrl;
    }
  } catch (error) {
    if (combinedSignal?.aborted) return new Response(null, { status: 499 });
    return Response.json(
      { error: error instanceof Error ? `Unable to reach evcc host: ${error.message}` : 'Host unreachable.' },
      { status: 502 },
    );
  }

  if (!upstream) return Response.json({ error: 'No response from evcc host.' }, { status: 502 });

  const hadContentEncoding = upstream.headers.has('content-encoding');
  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (STRIPPED_RESPONSE_HEADERS.has(lower) || lower.startsWith('access-control-')) return;
    if (hadContentEncoding && (lower === 'content-encoding' || lower === 'content-length')) return;
    responseHeaders.set(key, value);
  });
  responseHeaders.set('x-content-type-options', 'nosniff');
  responseHeaders.set('content-security-policy', "sandbox; default-src 'none'");

  const statusWithoutBody = upstream.status === 204 || upstream.status === 205 || upstream.status === 304;
  return new Response(statusWithoutBody ? null : upstream.body, {
    headers: responseHeaders,
    status: upstream.status,
  });
}

export async function loginEvccAdminPassword(input: {
  readonly serverUrl: string;
  readonly password: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}): Promise<
  | { readonly ok: true; readonly authCookieValue: string; readonly serverUrl: string }
  | { readonly ok: false; readonly statusCode: number; readonly error: string }
> {
  let normalizedServerUrl: string;
  try {
    normalizedServerUrl = normalizeEvccServerUrl(input.serverUrl);
  } catch (error) {
    return {
      ok: false,
      statusCode: error instanceof EvccProxyValidationError ? error.statusCode : 400,
      error: error instanceof Error ? error.message : 'Invalid evcc URL.',
    };
  }
  if (!input.password) {
    return { ok: false, statusCode: 400, error: 'Admin password is required.' };
  }

  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const base = normalizedServerUrl.replace(/\/+$/u, '');
  let res: Response;
  try {
    res = await fetchImpl(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ password: input.password }),
      redirect: 'manual',
      signal: AbortSignal.timeout(input.timeoutMs ?? 8000),
    });
  } catch (error) {
    return {
      ok: false,
      statusCode: 502,
      error: error instanceof Error ? `Unable to reach evcc login: ${error.message}` : 'Login failed.',
    };
  }

  if (!res.ok) {
    return {
      ok: false,
      statusCode: res.status,
      error: res.status === 401 ? 'evcc rejected the admin password (HTTP 401).' : `evcc login returned HTTP ${res.status}.`,
    };
  }

  const setCookie = res.headers.get('set-cookie') ?? '';
  const match = setCookie.match(/(?:^|,\s*)auth=([^;,\s]+)/u);
  if (!match?.[1]) {
    return { ok: false, statusCode: 502, error: 'evcc login succeeded but did not issue an auth session cookie.' };
  }
  return { ok: true, authCookieValue: match[1], serverUrl: normalizedServerUrl };
}

export async function testEvccConnection(input: {
  readonly serverUrl: string;
  readonly authMode?: EvccAuthMode;
  readonly secret?: string | null;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<EvccConnectionTestResult> {
  let normalizedServerUrl: string;
  let secret: string | null;
  try {
    normalizedServerUrl = normalizeEvccServerUrl(input.serverUrl || DEFAULT_EVCC_URL);
    secret = validateOptionalEvccSecret(input.secret);
  } catch (error) {
    return {
      ok: false,
      statusCode: error instanceof EvccProxyValidationError ? error.statusCode : 400,
      error: error instanceof Error ? error.message : 'Invalid evcc connection settings.',
    };
  }

  const authMode: EvccAuthMode = secret ? (input.authMode === 'cookie' ? 'cookie' : 'api-key') : 'none';
  const serverOrigin = new URL(normalizedServerUrl).origin;
  const rendererOrigin = 'https://evcc.invalid';
  const tempAllowlist = new EvccOriginAllowlist(null, [serverOrigin]);
  const proxyBase = encodeEvccProxyBaseUrl(normalizedServerUrl, rendererOrigin);

  const stateRes = await handleEvccProxyRequest(
    new Request(`${proxyBase}/api/state`, {
      method: 'GET',
      headers: { accept: 'application/json', origin: rendererOrigin },
    }),
    {
      allowlist: tempAllowlist,
      activeServerUrl: normalizedServerUrl,
      getActiveAuthHeaders: (origin): Record<string, string> | null => {
        if (origin !== serverOrigin) return null;
        if (authMode === 'api-key' && secret) return { authorization: `Bearer ${secret}` };
        if (authMode === 'cookie' && secret) return { cookie: `auth=${secret}` };
        return {};
      },
      isHardwareControlUnlocked: () => false,
      fetchImpl: input.fetchImpl,
      rendererOrigin,
      signal: input.signal,
      timeoutMs: input.timeoutMs ?? 8000,
    },
  );

  if (stateRes.status === 401 || stateRes.status === 403) {
    return {
      ok: false,
      statusCode: stateRes.status,
      error: `evcc rejected credentials on /api/state (HTTP ${stateRes.status}).`,
    };
  }
  if (!stateRes.ok) {
    const errBody = (await stateRes.json().catch(() => null)) as { error?: unknown } | null;
    return {
      ok: false,
      statusCode: stateRes.status,
      error:
        typeof errBody?.error === 'string'
          ? errBody.error
          : `Unable to reach evcc GET /api/state (HTTP ${stateRes.status}).`,
    };
  }

  const raw = (await stateRes.json().catch(() => null)) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object') {
    return { ok: false, statusCode: 502, error: 'Host responded to /api/state without valid JSON.' };
  }
  // Support both direct evcc OpenAPI 3.1 root object and legacy `{ result: {...} }` wrapper
  const state = (raw.result && typeof raw.result === 'object' ? raw.result : raw) as Record<string, unknown>;
  const loadpoints = Array.isArray(state.loadpoints) ? state.loadpoints : [];

  return {
    ok: true,
    statusCode: 200,
    serverUrl: normalizedServerUrl,
    serverOrigin,
    siteTitle: typeof state.siteTitle === 'string' && state.siteTitle ? state.siteTitle : 'evcc Site',
    version: typeof state.version === 'string' ? state.version : 'unknown',
    loadpointCount: loadpoints.length,
  };
}
