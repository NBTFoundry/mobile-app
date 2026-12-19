// SPDX-License-Identifier: MPL-2.0
/** Home Assistant's REST API, as the forward of HA Bridge's values uses it: the address checked,
 * the states set for a car's values (`POST /api/states/<entity>`), the test (`GET /api/`), and
 * every failure as a fixed code. The token is only ever put in the Authorization header. */
import { HA_SENSORS, type HaRow } from './haBridge';

export type HaErrorCode = 'bad-url' | 'not-https' | 'credentials' | 'local' | 'bad-token'
  | 'unauthorized' | 'not-found' | 'network' | 'timeout' | 'status' | 'reply';

export class HaError extends Error {
  constructor(readonly code: HaErrorCode, readonly status?: number) {
    super(code);
    this.name = 'HaError';
  }
}

export const HA_URL_MAX = 200;
export const HA_TOKEN_MAX = 1024;
export const HA_TIMEOUT_MS = 8000;
/** The test's answer is a line of JSON; anything longer is not Home Assistant's. */
const REPLY_MAX = 4096;

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PATH = /^(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%-]*)*$/;
/** Names only a home network resolves. */
const LOCAL_SUFFIXES = ['.local', '.lan', '.localhost', '.localdomain', '.internal', '.home.arpa'];

function localIpv4(octets: number[]): boolean {
  const [a, b] = octets as [number, number];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168);
}

/** A host the phone reaches on mobile data: not a private, loopback or link-local address, nor a
 * name of the home network. Throws `bad-url` or `local`. */
function checkHost(host: string): void {
  if (host.startsWith('[')) {
    if (!/^\[[0-9a-f:.]{2,45}\]$/.test(host) || !host.includes(':')) throw new HaError('bad-url');
    if (/^\[(?:::1?|f[cd][0-9a-f]{0,2}:.*|fe[89ab][0-9a-f]?:.*)\]$/.test(host)) throw new HaError('local');
    return;
  }
  if (host.length > 253 || !host.split('.').every(label => LABEL.test(label))) throw new HaError('bad-url');
  if (/^[0-9.]+$/.test(host)) {
    const octets = host.split('.').map(Number);
    if (octets.length !== 4 || octets.some(o => o > 255)) throw new HaError('bad-url');
    if (localIpv4(octets)) throw new HaError('local');
    return;
  }
  if (!host.includes('.') || host === 'localhost' || LOCAL_SUFFIXES.some(s => host.endsWith(s))) throw new HaError('local');
}

/**
 * Home Assistant's address as typed, checked and made plain: `https://` added when no scheme
 * was given, the host in lower case, no `/` at the end. HTTPS only (release builds allow plain
 * HTTP only to the car), no user name or password, no query, an address of the internet.
 */
export function checkHaUrl(input: string): string {
  let text = input.trim();
  if (!text || text.length > HA_URL_MAX || /[\s\x00-\x1f\x7f]/.test(text)) throw new HaError('bad-url');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  const match = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)$/i.exec(text);
  if (!match) throw new HaError('bad-url');
  const [, scheme = '', authority = '', path = ''] = match;
  if (scheme.toLowerCase() !== 'https') throw new HaError('not-https');
  if (authority.includes('@')) throw new HaError('credentials');
  const parts = /^(\[[^\]]*\]|[^:]*)(?::([0-9]{1,5}))?$/.exec(authority.toLowerCase());
  // A name may end in the root's dot: the same host.
  const host = parts?.[1]?.replace(/^([^[].*)\.$/, '$1'), port = parts?.[2];
  if (!host || (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) || !PATH.test(path)) {
    throw new HaError('bad-url');
  }
  checkHost(host);
  return `https://${host}${port ? `:${Number(port)}` : ''}${path.replace(/\/+$/, '')}`;
}

/** A long-lived access token as pasted (spaces around it dropped), or `bad-token`. */
export function checkHaToken(input: string): string {
  const token = input.trim();
  if (token.length < 20 || token.length > HA_TOKEN_MAX || !/^[\x21-\x7e]+$/.test(token)) throw new HaError('bad-token');
  return token;
}

/** The car's part of its entity ids: its name in lower case, `_` for every run of other
 * characters; `nbt_car` for a name with none left. */
export function carSlug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'nbt_car';
}

export type HaState = { entityId: string; state: string; attributes: Record<string, string | number> };

const inRange = (value: number, limit: number) => Number.isFinite(value) && Math.abs(value) <= limit;

/** The states for a car's values: a sensor each, and the car on the map when it has a position. */
export function haStates(carName: string, rows: readonly HaRow[]): HaState[] {
  const car = carSlug(carName);
  const states: HaState[] = rows.map(({ key, value }) => {
    const sensor: { unit: string; deviceClass?: string; stateClass?: string } = HA_SENSORS[key];
    const attributes: Record<string, string> = { friendly_name: `${carName} ${key.replace(/_/g, ' ')}`,
      unit_of_measurement: sensor.unit };
    if (sensor.deviceClass) attributes.device_class = sensor.deviceClass;
    if (sensor.stateClass) attributes.state_class = sensor.stateClass;
    return { entityId: `sensor.${car}_${key}`, state: value, attributes };
  });
  const latitude = Number(rows.find(r => r.key === 'latitude')?.value);
  const longitude = Number(rows.find(r => r.key === 'longitude')?.value);
  if (inRange(latitude, 90) && inRange(longitude, 180)) {
    states.push({ entityId: `device_tracker.${car}`, state: 'unknown',
      attributes: { latitude, longitude, source_type: 'gps', friendly_name: carName } });
  }
  return states;
}

export type HaRequest = { url: string; method: 'GET' | 'POST'; headers: Record<string, string>; body?: string };

/** Sets one state; `base` is a checked address. */
export function stateRequest(base: string, token: string, state: HaState): HaRequest {
  return { url: `${base}/api/states/${state.entityId}`, method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: state.state, attributes: state.attributes }) };
}

/** Asks whether the API answers with this token. */
export function pingRequest(base: string, token: string): HaRequest {
  return { url: `${base}/api/`, method: 'GET', headers: { Authorization: `Bearer ${token}` } };
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Pick<Response, 'status' | 'ok' | 'text'>>;

/** Sends `request`; its answer's text when `read`. Throws HaError only: a refused token, no API
 * at the address, no answer in time, no connection, another status. */
export async function callHa(request: HaRequest, read = false, fetcher: Fetcher = fetch,
  timeoutMs = HA_TIMEOUT_MS): Promise<string> {
  const abort = new AbortController();
  let late = false;
  const timer = setTimeout(() => { late = true; abort.abort(); }, timeoutMs);
  try {
    let response: Awaited<ReturnType<Fetcher>>;
    try {
      response = await fetcher(request.url, { method: request.method, headers: request.headers, body: request.body,
        signal: abort.signal, credentials: 'omit' });
    } catch {
      throw new HaError(late ? 'timeout' : 'network');
    }
    if (response.status === 401 || response.status === 403) throw new HaError('unauthorized', response.status);
    if (response.status === 404) throw new HaError('not-found', 404);
    if (!response.ok) throw new HaError('status', response.status);
    if (!read) return '';
    try {
      return await response.text();
    } catch {
      throw new HaError(late ? 'timeout' : 'network');
    }
  } finally {
    clearTimeout(timer);
  }
}

/** Home Assistant answers the test with `{"message": "API running."}`; anything else is not it. */
export async function testHa(base: string, token: string, fetcher: Fetcher = fetch): Promise<void> {
  const text = await callHa(pingRequest(base, token), true, fetcher);
  let message: unknown;
  try {
    message = text.length <= REPLY_MAX ? (JSON.parse(text) as { message?: unknown } | null)?.message : undefined;
  } catch {
    message = undefined;
  }
  if (message !== 'API running.') throw new HaError('reply');
}
