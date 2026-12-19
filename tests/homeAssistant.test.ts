// SPDX-License-Identifier: MPL-2.0
/** The Home Assistant setting on the phone (SecureStore) and the forward as the app runs it: only
 * over a link the app holds to a car with HA Bridge, in front, when turned on. */
import type { CompanionResult } from '../src/car/companion';
import type { CarRecord } from '../src/store/cars';

const mockStorage = new Map<string, string>();
const mockOptions: unknown[] = [];
const mockAppState = { currentState: 'active', listeners: [] as ((state: string) => void)[] };

jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: async (key: string) => mockStorage.get(key) ?? null,
  setItemAsync: async (key: string, value: string, options?: unknown) => { mockOptions.push(options); mockStorage.set(key, value); },
  deleteItemAsync: async (key: string) => { mockStorage.delete(key); },
}));
jest.mock('react-native', () => ({
  AppState: {
    get currentState() { return mockAppState.currentState; },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      mockAppState.listeners.push(listener);
      return { remove: () => { mockAppState.listeners = mockAppState.listeners.filter(l => l !== listener); } };
    },
  },
}));
jest.mock('../modules/car-link', () => ({ CarLink: { addListener: jest.fn() } }));
jest.mock('../src/car/companion', () => ({ readHeldCompanion: jest.fn() }));

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.payload-part.signature-part';
const car = { id: '0123456789abcdef', name: 'My BMW', ssid: 'DIRECT-car', passphrase: 'p', address: '172.16.222.1:8080',
  keyAlias: 'car-0123456789abcdef', keyId: 'ab'.repeat(32), protection: 'tee',
  apps: [{ id: 'ha-bridge', version: '0.1.0', sequence: '1', running: true }], appsSeenAt: 1 } as CarRecord;

type Companion = { readHeldCompanion: jest.Mock<Promise<CompanionResult | { unheld: true }>, [CarRecord, string]> };

/** A fresh copy of the modules, as at the app's start. */
async function load() {
  jest.resetModules();
  return {
    store: await import('../src/store/homeAssistant'),
    forward: await import('../src/car/homeAssistant'),
    link: await import('../src/car/connection'),
    companion: (await import('../src/car/companion')) as unknown as Companion,
  };
}

const pageOf = (...rows: string[]): CompanionResult => ({ page: { on: true, sequence: '1',
  widgets: [{ kind: 'title', text: 'HA Bridge' }, { kind: 'text', text: 'nbt-ha=1' }, ...rows.map(text => ({ kind: 'text' as const, text }))] } });

let fetchMock: jest.Mock;
beforeEach(() => {
  mockStorage.clear();
  mockOptions.length = 0;
  mockAppState.currentState = 'active';
  mockAppState.listeners = [];
  fetchMock = jest.fn(async () => ({ status: 200, ok: true, text: async () => '{}' }));
  global.fetch = fetchMock as unknown as typeof fetch;
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

describe('the setting', () => {
  it('keeps the address and the token on this device only; screens never get the token', async () => {
    const { store } = await load();
    await store.saveHomeAssistant('Home.Example.com/', TOKEN);
    expect(mockStorage.get('ha.token')).toBe(TOKEN);
    expect(JSON.parse(mockStorage.get('ha.settings')!)).toEqual({ url: 'https://home.example.com' });
    expect(mockOptions).toEqual([{ keychainAccessible: 6 }, { keychainAccessible: 6 }]);
    expect(store.homeAssistant()).toEqual({ ready: true, url: 'https://home.example.com', on: false, token: true });
    expect(JSON.stringify(store.homeAssistant())).not.toContain(TOKEN);
    expect(await store.setHomeAssistantOn(true)).toBe(true);
    expect(JSON.parse(mockStorage.get('ha.settings')!)).toEqual({ url: 'https://home.example.com', on: true });
    // Another address keeps the token; a bad one keeps everything.
    await store.saveHomeAssistant('https://ha.example.org');
    expect(store.haToken()).toBe(TOKEN);
    await expect(store.saveHomeAssistant('http://ha.example.org', 'y'.repeat(40))).rejects.toMatchObject({ code: 'not-https' });
    await expect(store.saveHomeAssistant('https://ha.example.org', 'short')).rejects.toMatchObject({ code: 'bad-token' });
    expect(store.haToken()).toBe(TOKEN);
    expect(store.homeAssistant()).toMatchObject({ url: 'https://ha.example.org', on: true });
    await store.removeHomeAssistantToken();
    expect(mockStorage.has('ha.token')).toBe(false);
    expect(store.homeAssistant()).toEqual({ ready: true, url: 'https://ha.example.org', on: false, token: false });
    expect(await store.setHomeAssistantOn(true)).toBe(false);
  });

  it('checks what it reads back', async () => {
    mockStorage.set('ha.settings', '{"url":"http://ha.example.com","on":true}');
    mockStorage.set('ha.token', TOKEN);
    let { store } = await load();
    await store.loadHomeAssistant();
    expect(store.homeAssistant()).toEqual({ ready: true, url: undefined, on: false, token: true });
    mockStorage.set('ha.settings', '{"url":"https://ha.example.com","on":true}');
    mockStorage.set('ha.token', 'bad token');
    ({ store } = await load());
    await store.loadHomeAssistant();
    expect(store.homeAssistant()).toEqual({ ready: true, url: 'https://ha.example.com', on: false, token: false });
    mockStorage.set('ha.settings', 'not json');
    ({ store } = await load());
    await store.loadHomeAssistant();
    expect(store.homeAssistant()).toMatchObject({ on: false, url: undefined });
  });
});

describe('the forward', () => {
  async function started(rows = ['speed=88', 'battery=91']) {
    mockStorage.set('ha.settings', '{"url":"https://ha.example.com","on":true}');
    mockStorage.set('ha.token', TOKEN);
    const modules = await load();
    modules.companion.readHeldCompanion.mockResolvedValue(pageOf(...rows));
    modules.forward.setHaCars([car]);
    const stop = modules.forward.followHomeAssistant();
    await jest.advanceTimersByTimeAsync(0);
    return { ...modules, stop };
  }

  it('reads nothing until the app holds a link to the car', async () => {
    const { companion, forward, link, stop } = await started();
    expect(companion.readHeldCompanion).not.toHaveBeenCalled();
    expect(forward.haForwardStatus().waiting).toBe('link');
    link.setConnection({ state: 'connected', ssid: 'DIRECT-car', carId: car.id });
    await jest.advanceTimersByTimeAsync(0);
    expect(companion.readHeldCompanion).toHaveBeenCalledWith(car, 'ha-bridge');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://ha.example.com/api/states/sensor.my_bmw_speed', 'https://ha.example.com/api/states/sensor.my_bmw_battery']);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' } });
    expect(forward.haForwardStatus()).toMatchObject({ sent: 2 });
    // The link let go: no more reads.
    link.setConnection({ state: 'none' });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(companion.readHeldCompanion).toHaveBeenCalledTimes(1);
    stop();
  });

  it('leaves a car without HA Bridge, the background and the switch off alone', async () => {
    const { companion, forward, link, store, stop } = await started();
    forward.setHaCars([{ ...car, apps: [] }]);
    link.setConnection({ state: 'connected', ssid: 'DIRECT-car', carId: car.id });
    await jest.advanceTimersByTimeAsync(10_000);
    expect(companion.readHeldCompanion).not.toHaveBeenCalled();
    expect(forward.haForwardStatus().waiting).toBe('app');
    forward.setHaCars([car]);
    await jest.advanceTimersByTimeAsync(0);
    expect(companion.readHeldCompanion).toHaveBeenCalledTimes(1);
    mockAppState.currentState = 'background';
    mockAppState.listeners.forEach(l => l('background'));
    await jest.advanceTimersByTimeAsync(60_000);
    expect(companion.readHeldCompanion).toHaveBeenCalledTimes(1);
    mockAppState.currentState = 'active';
    mockAppState.listeners.forEach(l => l('active'));
    await jest.advanceTimersByTimeAsync(0);
    expect(companion.readHeldCompanion).toHaveBeenCalledTimes(2);
    await store.setHomeAssistantOn(false);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(companion.readHeldCompanion).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    stop();
    expect(mockAppState.listeners).toEqual([]);
  });

  it('tests the address with the token typed, or the one saved', async () => {
    const { forward, store } = await load();
    fetchMock.mockResolvedValue({ status: 200, ok: true, text: async () => '{"message":"API running."}' });
    await expect(forward.testHomeAssistant('ha.example.com', TOKEN)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith('https://ha.example.com/api/', expect.objectContaining({ method: 'GET',
      headers: { Authorization: `Bearer ${TOKEN}` } }));
    await store.loadHomeAssistant();
    await expect(forward.testHomeAssistant('ha.example.com')).rejects.toMatchObject({ code: 'bad-token' });
    await expect(forward.testHomeAssistant('192.168.1.2', TOKEN)).rejects.toMatchObject({ code: 'local' });
  });
});
