// SPDX-License-Identifier: MPL-2.0
/** Sending while the phone is locked, as the app runs it, with a car built from the contract
 * (PROTOCOL.md, "Reader keys") that checks every signature, and the phone's two keys. */
import { createHash } from 'node:crypto';
import type { CarRecord } from '../src/store/cars';
import { SoftwareKey, verifyWith } from './support/softwareKey';

const mockStorage = new Map<string, string>();
let mockUnreadable = false;
const mockApp = { currentState: 'active', listeners: [] as ((state: string) => void)[] };
const mockEvents = new Map<string, ((event?: unknown) => void)[]>();
const mockLink = {
  addListener: (name: string, listener: () => void) => {
    mockEvents.set(name, [...mockEvents.get(name) ?? [], listener]);
    return { remove: jest.fn() };
  },
  join: jest.fn(async () => '172.16.222.1'), joinShared: jest.fn(async (): Promise<string | null> => null),
  release: jest.fn(), setDeskIp: jest.fn(), request: jest.fn(), closeUsb: jest.fn(),
  startForward: jest.fn(() => true), showForward: jest.fn(), stopForward: jest.fn(), forwardAllowed: jest.fn(() => true),
};
/** The Keystore: the pairing key signs while unlocked, the reader key always. */
const mockKeys = { locked: false, pairing: undefined as SoftwareKey | undefined, reader: undefined as SoftwareKey | undefined };
const mockDeviceKey = {
  sign: jest.fn(async (_alias: string, text: string) => {
    if (mockKeys.locked) throw Object.assign(new Error('x'), { code: 'ERR_KEY_LOCKED' });
    return mockKeys.pairing!.sign(text);
  }),
  createReader: jest.fn(async (_alias: string) => (mockKeys.reader = new SoftwareKey()).publicKey),
  signReader: jest.fn(async (_alias: string, text: string) => {
    if (!mockKeys.reader) throw Object.assign(new Error('x'), { code: 'ERR_KEY_MISSING' });
    return mockKeys.reader.sign(text);
  }),
  removeReader: jest.fn(async (_alias: string) => { mockKeys.reader = undefined; }),
};

jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => { if (mockUnreadable) throw new Error('locked'); return mockStorage.get(key) ?? null; },
  setItemAsync: async (key: string, value: string) => { mockStorage.set(key, value); },
  deleteItemAsync: async (key: string) => { mockStorage.delete(key); },
}));
jest.mock('expo-file-system', () => ({ Paths: { document: 'doc' }, File: class {}, Directory: class {} }));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: jest.fn(), deactivateKeepAwake: jest.fn() }));
jest.mock('react-native', () => ({
  AppRegistry: { registerHeadlessTask: jest.fn() },
  AppState: {
    get currentState() { return mockApp.currentState; },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mockApp.listeners.push(listener);
      return { remove: () => { mockApp.listeners = mockApp.listeners.filter(l => l !== listener); } };
    },
  },
  Platform: { OS: 'android', Version: 36 },
  PermissionsAndroid: { request: jest.fn(async () => 'granted'), PERMISSIONS: {}, RESULTS: { GRANTED: 'granted' } },
}));
jest.mock('../modules/car-link', () => ({ CarLink: mockLink }));
jest.mock('../src/car/crashes', () => ({ detectNewCrashes: jest.fn() }));
jest.mock('../modules/device-key', () => ({ DeviceKey: mockDeviceKey }));

const ID = '0123456789abcdef';
const HOST = '172.16.222.1:8080';
let car: CarRecord;

/** The car's side, from the contract. */
const unit = { old: false, busy: false, reader: undefined as string | undefined, nonce: 0, nonces: new Set<string>(),
  speed: 50, asked: [] as string[] };
type Request = { method: string; route: string; host: string; headers: Record<string, string>; text?: string };

function answer(r: Request): { status: number; body: string } {
  if (r.route === '/v1/nonce') return { status: 200, body: 'NBT-REQ-1\n' };
  const body = r.text ?? '';
  const nonce = r.headers['X-NBT-Nonce']!;
  const pairing = mockKeys.pairing!;
  const byReader = !!unit.reader && r.headers['X-NBT-Key'] === createHash('sha256').update(Buffer.from(unit.reader, 'hex')).digest('hex');
  const key = r.headers['X-NBT-Key'] === pairing.keyId ? pairing.publicKey : byReader ? unit.reader! : undefined;
  const text = `NBT-REQ-1\n${r.method}\n${r.route}\n${r.host}\n${nonce}\n${Buffer.byteLength(body)}\n${createHash('sha256').update(body).digest('hex')}\n`;
  unit.asked.push(`${byReader ? 'reader' : 'pairing'} ${r.route}`);
  if (!unit.nonces.delete(nonce) || !key || !verifyWith(key, text, r.headers['X-NBT-Signature']!)
    || (byReader && (r.route !== '/v1/companion' || body !== 'ha-bridge\n'))) return { status: 403, body: 'ERR authentication\n' };
  if (r.route === '/v1/reader') {
    if (unit.old) return { status: 400, body: 'ERR invalid-request\n' };
    if (unit.busy) return { status: 503, body: 'ERR request\n' };
    const m = /^NBTREAD1\napp=ha-bridge\nkey=(04[0-9a-f]{128})?\n$/.exec(body);
    if (!m) return { status: 400, body: 'ERR request\n' };
    unit.reader = m[1];
    return { status: 200, body: 'OK\n' };
  }
  return r.route === '/v1/companion' ? { status: 200, body: `${unit.speed++}` } : { status: 404, body: 'ERR route\n' };
}

let fetchMock: jest.Mock;
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockUnreadable = false;
  Object.assign(mockKeys, { locked: false, pairing: new SoftwareKey(), reader: undefined });
  Object.assign(unit, { old: false, busy: false, reader: undefined, nonces: new Set(), asked: [] });
  mockLink.joinShared.mockResolvedValue(null);
  mockLink.request.mockImplementation(async (r: Request) => {
    const reply = answer(r);
    const nonce = (++unit.nonce).toString(16).padStart(64, '0');
    unit.nonces.add(nonce);
    return { ...reply, nonce };
  });
  car = { id: ID, name: 'My BMW', ssid: 'DIRECT-car', passphrase: 'password', address: HOST, keyAlias: `car-${ID}`,
    keyId: mockKeys.pairing!.keyId, protection: 'tee', apps: [{ id: 'ha-bridge', version: '0.1.0', sequence: '1', running: true }],
    appsSeenAt: 1 } as CarRecord;
  mockStorage.clear();
  mockStorage.set('ha.settings', '{"url":"https://ha.example.com","on":true,"background":true}');
  mockStorage.set('ha.token', 'x'.repeat(40));
  fetchMock = jest.fn(async () => ({ status: 200, ok: true, text: async () => '[]' }));
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

const state = (next: string) => { mockApp.currentState = next; mockApp.listeners.forEach(l => l(next)); };
const emit = (name: string, event?: unknown) => mockEvents.get(name)?.forEach(l => l(event));
const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const MINUTE = 60_000;

async function start(join = true) {
  jest.resetModules();
  mockApp.currentState = 'active';
  mockApp.listeners = [];
  mockEvents.clear();
  jest.doMock('../src/protocol/companion', () => ({
    ...jest.requireActual('../src/protocol/companion'),
    parseCompanion: (body: string) => ({ on: true, sequence: '1', widgets: [{ kind: 'text', text: 'nbt-ha=1' },
      { kind: 'text', text: `speed=${body}` }, { kind: 'text', text: 'latitude=48.1' }, { kind: 'text', text: 'longitude=11.5' }] }),
  }));
  await import('../src/car/haBackgroundHost');
  const forward = await import('../src/car/homeAssistant');
  const transport = await import('../src/car/transport');
  const store = await import('../src/store/homeAssistant');
  forward.setHaCars([car]);
  forward.followHomeAssistant();
  await pass(0);
  const link = async () => { await transport.onCarNetwork(car, async () => undefined, undefined, true); await pass(0); };
  if (join) { await link(); await pass(10_000); }
  return { forward, store, link };
}

async function sends(ms = 30_000): Promise<boolean> {
  const before = fetchMock.mock.calls.length;
  await pass(ms);
  return fetchMock.mock.calls.length > before;
}
const lock = () => { mockKeys.locked = true; state('background'); };

it('goes on over hours with the phone locked, its key reading HA Bridge’s page alone', async () => {
  const { forward } = await start();
  expect(unit.reader).toBe(mockKeys.reader!.publicKey);
  expect(unit.asked.filter(a => a === 'pairing /v1/reader')).toHaveLength(1);
  expect(unit.asked.some(a => a.startsWith('reader'))).toBe(false); // unlocked: the pairing key reads
  unit.asked = [];
  lock();
  await pass(120 * MINUTE);
  expect(await sends()).toBe(true);
  expect(forward.haForwardStatus()).toMatchObject({ car: undefined, waiting: undefined });
  expect(mockLink.showForward).not.toHaveBeenCalled(); // still "Sending the values of …"
  expect(mockLink.stopForward).not.toHaveBeenCalled();
  expect(new Set(unit.asked)).toEqual(new Set(['reader /v1/companion']));
  // The position goes with Home Assistant's zones, asked for while locked too.
  const urls = fetchMock.mock.calls.slice(-20).map(call => String(call[0]));
  expect(urls.some(url => url.includes('device_tracker'))).toBe(true);
  expect(urls.length).toBeGreaterThan(0);
  // Unlocked: the pairing key again, and no second reader.
  mockKeys.locked = false;
  await pass(10_000);
  unit.asked = [];
  await pass(30_000);
  expect(new Set(unit.asked)).toEqual(new Set(['pairing /v1/companion']));
  expect(mockDeviceKey.createReader).toHaveBeenCalledTimes(1);
});

it('finds the car again on a network another app joined, with the phone locked', async () => {
  await start();
  lock();
  await pass(MINUTE);
  emit('onNetwork', { state: 'lost' });
  expect(await sends()).toBe(false);
  mockLink.joinShared.mockResolvedValue('172.16.222.1');
  await pass(MINUTE);
  expect(await sends()).toBe(true);
});

it('ends 10 minutes after a car goes, with the phone locked', async () => {
  await start();
  lock();
  await pass(MINUTE);
  mockLink.request.mockRejectedValue(new Error('timeout'));
  await pass(12 * MINUTE);
  expect(mockLink.stopForward).toHaveBeenCalledTimes(1);
});

it('registers again after the car refused the key, once the phone is unlocked, and never in a loop', async () => {
  const { forward } = await start();
  lock();
  await pass(MINUTE);
  const first = mockKeys.reader!.publicKey;
  unit.reader = undefined; // the car no longer knows it
  unit.asked = [];
  await pass(20 * MINUTE);
  // Twice in a row: the first could be about a nonce.
  expect(unit.asked).toEqual(['pairing /v1/companion', 'pairing /v1/companion']);
  expect(forward.haForwardStatus().car).toBe('locked');
  expect(mockLink.stopForward).not.toHaveBeenCalled();
  mockKeys.locked = false;
  await pass(MINUTE);
  expect(unit.reader).toBe(mockKeys.reader!.publicKey);
  expect(unit.reader).not.toBe(first);
  expect(mockDeviceKey.createReader).toHaveBeenCalledTimes(2);
  mockKeys.locked = true;
  expect(await sends()).toBe(true);
});

it('keeps the key when only the nonce was too old', async () => {
  await start();
  lock();
  await pass(MINUTE);
  const key = unit.reader;
  unit.nonces.clear();
  expect(await sends()).toBe(true);
  expect(unit.reader).toBe(key);
  expect(mockDeviceKey.removeReader).not.toHaveBeenCalled();
});

it('takes the key back from the phone and the car with either switch', async () => {
  for (const off of ['setHomeAssistantBackground', 'setHomeAssistantOn'] as const) {
    unit.reader = undefined;
    mockStorage.delete('ha.readers');
    mockStorage.set('ha.settings', '{"url":"https://ha.example.com","on":true,"background":true}');
    const { store } = await start();
    expect(unit.reader).toBeDefined();
    await store[off](false);
    await pass(0);
    expect(mockKeys.reader).toBeUndefined();
    expect(unit.reader).toBeUndefined();
    expect(mockStorage.has('ha.readers')).toBe(false);
  }
});

it('takes it back from the car over the next link an action makes, making none itself', async () => {
  const { store, link } = await start();
  emit('onNetwork', { state: 'lost' });
  await store.setHomeAssistantBackground(false);
  await pass(MINUTE);
  expect(mockKeys.reader).toBeUndefined();
  expect(unit.reader).toBeDefined();
  expect(mockLink.join).toHaveBeenCalledTimes(1);
  await link();
  expect(unit.reader).toBeUndefined();
});

it('pauses while locked with an older manager, which it asks once', async () => {
  unit.old = true;
  const { forward } = await start();
  await pass(5 * MINUTE);
  expect(unit.asked.filter(a => a.endsWith('/v1/reader'))).toHaveLength(1);
  expect(mockKeys.reader).toBeUndefined();
  lock();
  await pass(5 * MINUTE);
  expect(await sends()).toBe(false);
  expect(forward.haForwardStatus().car).toBe('locked');
  expect(mockDeviceKey.signReader).not.toHaveBeenCalled();
});

it('does nothing without the background switch', async () => {
  mockStorage.set('ha.settings', '{"url":"https://ha.example.com","on":true}');
  await start();
  expect(await sends()).toBe(true);
  expect(mockDeviceKey.createReader).not.toHaveBeenCalled();
  expect(unit.asked.some(a => a.endsWith('/v1/reader'))).toBe(false);
});

it('makes no key while Android does not let it go on in the background', async () => {
  mockLink.startForward.mockReturnValue(false);
  await start();
  expect(await sends()).toBe(true); // in front
  expect(mockDeviceKey.createReader).not.toHaveBeenCalled();
  mockLink.startForward.mockReturnValue(true);
});

it('ends cleanly when JavaScript restarts while secure storage cannot be read, and is set up again once it can', async () => {
  await start();
  jest.clearAllTimers(); // what ran before the restart is gone
  mockUnreadable = true;
  const { forward, store } = await start(false);
  mockLink.startForward.mockClear();
  lock();
  expect(await sends(12 * MINUTE)).toBe(false);
  expect(mockLink.startForward).not.toHaveBeenCalled();
  expect(store.homeAssistant()).toMatchObject({ ready: true, on: false });
  mockUnreadable = false;
  mockKeys.locked = false;
  state('active');
  forward.followHomeAssistant();
  await store.loadHomeAssistant();
  expect(store.homeAssistant()).toMatchObject({ on: true, token: true, background: true });
});
