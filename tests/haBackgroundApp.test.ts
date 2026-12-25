// SPDX-License-Identifier: MPL-2.0
/** The forward in the background as the app runs it, from the switch to Android's service: the
 * link kept and let go, the headless task, Stop, the screens gone and back, a locked phone, and
 * builds without the service. */
import type { CarRecord } from '../src/store/cars';

const mockStorage = new Map<string, string>();
const mockApp = { currentState: 'active', listeners: [] as ((state: string) => void)[] };
const mockEvents = new Map<string, ((event?: unknown) => void)[]>();
const mockTasks = new Map<string, () => () => Promise<void>>();
const mockService = { startForward: jest.fn(() => true), showForward: jest.fn(), stopForward: jest.fn(), forwardAllowed: jest.fn(() => true) };
const mockLink = {
  addListener: jest.fn((name: string, listener: () => void) => {
    mockEvents.set(name, [...mockEvents.get(name) ?? [], listener]);
    return { remove: jest.fn() };
  }),
  join: jest.fn(async () => '172.16.222.1'), joinShared: jest.fn(async (): Promise<string | null> => null),
  release: jest.fn(), setDeskIp: jest.fn(), request: jest.fn(), closeUsb: jest.fn(),
};
let mockNative = true;
const mockSign = jest.fn(async () => 'ab');

jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStorage.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mockStorage.set(key, value); },
  deleteItemAsync: async (key: string) => { mockStorage.delete(key); },
}));
jest.mock('expo-file-system', () => ({ Paths: { document: 'doc' }, File: class {}, Directory: class {} }));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: jest.fn(), deactivateKeepAwake: jest.fn() }));
jest.mock('react-native', () => ({
  AppRegistry: { registerHeadlessTask: (name: string, task: () => () => Promise<void>) => mockTasks.set(name, task) },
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
jest.mock('../modules/car-link', () => ({ get CarLink() { return mockNative ? { ...mockLink, ...mockService } : mockLink; } }));
jest.mock('../src/car/crashes', () => ({ detectNewCrashes: jest.fn() }));
jest.mock('../modules/device-key', () => ({ DeviceKey: { sign: () => mockSign() } }));

const car = { id: '0123456789abcdef', name: 'My BMW', ssid: 'DIRECT-car', passphrase: 'password', address: '172.16.222.1:8080',
  keyAlias: 'car-0123456789abcdef', keyId: 'ab'.repeat(32), protection: 'tee',
  apps: [{ id: 'ha-bridge', version: '0.1.0', sequence: '1', running: true }], appsSeenAt: 1 } as CarRecord;

let speed = 50;

let fetchMock: jest.Mock;
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockNative = true;
  mockApp.currentState = 'active';
  mockApp.listeners = [];
  mockEvents.clear();
  mockTasks.clear();
  mockSign.mockImplementation(async () => 'ab');
  mockStorage.clear();
  mockStorage.set('ha.settings', '{"url":"https://ha.example.com","on":true,"background":true}');
  mockStorage.set('ha.token', 'x'.repeat(40));
  mockLink.joinShared.mockResolvedValue(null);
  mockService.startForward.mockReturnValue(true);
  fetchMock = jest.fn(async () => ({ status: 200, ok: true, text: async () => '{}' }));
  global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

const state = (next: string) => { mockApp.currentState = next; mockApp.listeners.forEach(l => l(next)); };
const emit = (name: string, event?: unknown) => mockEvents.get(name)?.forEach(l => l(event));
const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);
const MINUTE = 60_000;

/** The app opened with the car's Wi-Fi joined by an action, as App.tsx wires it. */
async function linked() {
  jest.resetModules();
  const { requestDomain } = await import('../src/protocol/signing');
  const domain = requestDomain('172.16.222.1:8080');
  // The car as the native link answers for it: a nonce, then HA Bridge's page, whose speed changes.
  mockLink.request.mockImplementation(async (request: { route: string }) => ({ status: 200, nonce: 'cd'.repeat(32),
    body: request.route === '/v1/nonce' ? `${domain}\n` : `${speed++}` }));
  jest.doMock('../src/protocol/companion', () => ({
    ...jest.requireActual('../src/protocol/companion'),
    parseCompanion: (body: string) => ({ on: true, sequence: '1', widgets: [{ kind: 'text', text: 'nbt-ha=1' },
      { kind: 'text', text: `speed=${body}` }] }),
  }));
  await import('../src/car/haBackgroundHost');
  const forward = await import('../src/car/homeAssistant');
  const transport = await import('../src/car/transport');
  const store = await import('../src/store/homeAssistant');
  const { currentConnection } = await import('../src/car/connection');
  forward.setHaCars([car]);
  const stop = forward.followHomeAssistant();
  await pass(0);
  await transport.onCarNetwork(car, async () => undefined, undefined, true);
  await pass(0);
  return { forward, transport, store, stop, currentConnection };
}

/** Reads and sends go on, or not, over the next half minute. */
async function sends(): Promise<boolean> {
  const before = fetchMock.mock.calls.length;
  await pass(30_000);
  return fetchMock.mock.calls.length > before;
}

it('goes on over the kept link for as long as the car gives values, with its timers kept running', async () => {
  const { currentConnection } = await linked();
  expect(mockService.startForward).toHaveBeenCalledWith('Home Assistant', 'Sending the values of My BMW.', 'Stop');
  // Android runs the task the service names: it lasts as long as the forward.
  const done = jest.fn();
  void mockTasks.get('NbtForward')!()().then(done);
  state('background');
  await pass(60 * MINUTE);
  expect(await sends()).toBe(true);
  expect(mockLink.release).not.toHaveBeenCalled();
  expect(currentConnection().state).toBe('connected');
  expect(done).not.toHaveBeenCalled();
  // Stop on the notification: nothing more is read or sent, and the car's network is let go at once.
  emit('onForwardEnd');
  await pass(0);
  expect(done).toHaveBeenCalled();
  expect(mockLink.release).toHaveBeenCalledTimes(1);
  expect(currentConnection().state).toBe('none');
  expect(await sends()).toBe(false);
  expect(mockLink.join).toHaveBeenCalledTimes(1);
});

it('starts nothing for the switch off or a build without the service, and lets the link go as before', async () => {
  for (const off of [() => mockStorage.set('ha.settings', '{"url":"https://ha.example.com","on":true}'),
    () => mockStorage.set('ha.settings', '{"url":"https://ha.example.com","background":true}'),
    () => { mockNative = false; }]) {
    mockStorage.set('ha.settings', '{"url":"https://ha.example.com","on":true,"background":true}');
    mockApp.currentState = 'active';
    mockApp.listeners = [];
    mockLink.release.mockClear();
    off();
    await linked();
    expect(mockService.startForward).not.toHaveBeenCalled();
    state('background');
    expect(await sends()).toBe(false);
    await pass(2 * MINUTE);
    expect(mockLink.release).toHaveBeenCalledTimes(1);
  }
  expect(mockTasks.size).toBe(1); // none registered by the build without it
});

it('ends with the switch, and the link then goes 5 minutes later in front', async () => {
  const { store } = await linked();
  await pass(20 * MINUTE);
  expect(mockLink.release).not.toHaveBeenCalled();
  await store.setHomeAssistantBackground(false);
  expect(mockService.stopForward).toHaveBeenCalledTimes(1);
  expect(await sends()).toBe(true); // in front, as before
  await pass(5 * MINUTE);
  expect(mockLink.release).toHaveBeenCalledTimes(1);
});

it('uses the car’s Wi-Fi once another app is on it again, never joins it, and gives up after 10 minutes', async () => {
  const { currentConnection } = await linked();
  state('background');
  emit('onNetwork', { state: 'lost' });
  await pass(0);
  expect(mockService.showForward).toHaveBeenLastCalledWith('Waiting for My BMW.');
  expect(await sends()).toBe(false);
  mockLink.joinShared.mockResolvedValue('172.16.222.1');
  await pass(30_000);
  expect(currentConnection()).toMatchObject({ state: 'connected', carId: car.id });
  expect(await sends()).toBe(true);
  mockLink.joinShared.mockResolvedValue(null);
  emit('onNetwork', { state: 'lost' });
  await pass(11 * MINUTE);
  expect(mockService.stopForward).toHaveBeenCalledTimes(1);
  expect(mockLink.join).toHaveBeenCalledTimes(1);
  const looked = mockLink.joinShared.mock.calls.length;
  await pass(5 * MINUTE);
  expect(mockLink.joinShared).toHaveBeenCalledTimes(looked);
});

it('goes on without the screens, and they take it over when they come back', async () => {
  const { forward, stop } = await linked();
  state('background');
  stop();
  expect(await sends()).toBe(true);
  const again = forward.followHomeAssistant();
  state('active');
  expect(await sends()).toBe(true);
  expect(mockService.startForward).toHaveBeenCalledTimes(1);
  state('background');
  again();
  emit('onForwardEnd');
  expect(await sends()).toBe(false);
  // Only transport.ts still listens to the app's state.
  expect(mockApp.listeners).toHaveLength(1);
});

it('says that the phone is locked, and goes on once it is unlocked', async () => {
  const { forward } = await linked();
  state('background');
  mockSign.mockRejectedValue(Object.assign(new Error('x'), { code: 'ERR_KEY_LOCKED' }));
  await pass(30 * MINUTE);
  expect(forward.haForwardStatus().car).toBe('locked');
  expect(mockService.showForward).toHaveBeenLastCalledWith('The phone is locked. Sending goes on once you unlock it.');
  expect(await sends()).toBe(false);
  expect(mockService.stopForward).not.toHaveBeenCalled();
  mockSign.mockImplementation(async () => 'ab');
  await pass(30_000);
  expect(await sends()).toBe(true);
});

it('keeps screens nobody sees from reading the car while timers run', async () => {
  jest.resetModules();
  const { laterWhenShown } = await import('../src/car/whenShown');
  const run = jest.fn();
  state('background');
  laterWhenShown(run, 2000);
  await pass(MINUTE);
  expect(run).not.toHaveBeenCalled();
  state('active');
  expect(run).toHaveBeenCalledTimes(1);
  expect(mockApp.listeners).toEqual([]);
  laterWhenShown(run, 2000)();
  laterWhenShown(run, 2000);
  await pass(2000);
  expect(run).toHaveBeenCalledTimes(2);
});
