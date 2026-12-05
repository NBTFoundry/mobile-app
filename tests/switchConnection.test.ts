// SPDX-License-Identifier: MPL-2.0
import { switchConnection } from '../src/car/switchConnection';
import { CarLink } from '../modules/car-link';
import { DeviceKey } from '../modules/device-key';
import { loadCars, saveCar, type CarRecord } from '../src/store/cars';
import { releaseCarNetwork, sessions } from '../src/car/transport';

const storage = new Map<string, string>();
const cancel = { cancelled: false };
jest.mock('expo-secure-store', () => ({ getItemAsync: async (key: string) => storage.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { storage.set(key, value); } }));
jest.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: jest.fn() },
  Platform: { OS: 'android', Version: 36 }, PermissionsAndroid: { request: async () => 'granted',
    PERMISSIONS: {}, RESULTS: { GRANTED: 'granted' } } }));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: jest.fn(), deactivateKeepAwake: jest.fn() }));
jest.mock('../modules/car-link', () => ({ CarLink: { openUsb: jest.fn(), closeUsb: jest.fn(), request: jest.fn(),
  usbAvailable: () => true, release: jest.fn(), join: jest.fn(), setDeskIp: jest.fn(), addListener: jest.fn() } }));
jest.mock('../modules/device-key', () => ({ DeviceKey: { sign: jest.fn(async () => 'aa'), create: jest.fn() } }));
jest.mock('../src/car/messages', () => ({ describeError: (e: Error) => e.message }));
jest.mock('../src/car/usbPairing', () => ({ usbAvailable: () => true }));
jest.mock('../src/car/operations', () => ({
  act: async (_name: string, _title: string, _detail: string, run: (id: number, cancel: { cancelled: boolean }) => Promise<{ value: unknown }>) => (await run(1, cancel)).value,
  anyListener: async (car: CarRecord) => sessions(car).worker,
}));
const car: CarRecord = { id: '0123456789abcdef', name: 'My BMW', connection: 'wifi', ssid: 'DIRECT-car',
  passphrase: 'password', bssid: '02:11:22:33:44:55', address: '172.16.222.1:8080',
  keyAlias: 'car-0123456789abcdef', keyId: 'cd'.repeat(32), protection: 'tee' };
const target = `usb:${'ab'.repeat(16)}:worker`;
beforeEach(async () => {
  jest.useFakeTimers(); storage.clear(); jest.clearAllMocks(); cancel.cancelled = false;
  await saveCar(car, true);
  jest.mocked(CarLink.openUsb!).mockResolvedValue(target);
  jest.mocked(CarLink.join).mockResolvedValue('172.16.222.1');
  jest.mocked(CarLink.request).mockImplementation(async r => ({ status: 200, nonce: '01'.repeat(32),
    body: r.route === '/v1/nonce' ? (r.host.startsWith('usb:') ? 'NBT-REQ-USB-1\n' : 'NBT-REQ-1\n') : 'APPS\t0\n' }));
});
afterEach(() => { releaseCarNetwork(); jest.useRealTimers(); });

it('verifies the existing key over USB, saves both transports and reuses Wi-Fi without rescanning', async () => {
  const usb = await switchConnection(car, 'usb');
  expect(usb).toMatchObject({ connection: 'usb', keyId: car.keyId, name: car.name });
  expect(CarLink.join).not.toHaveBeenCalled();
  expect(DeviceKey.create).not.toHaveBeenCalled();
  expect(DeviceKey.sign).toHaveBeenCalledWith(car.keyAlias, expect.stringContaining('NBT-REQ-USB-1'));
  // Avoid the intentional Wi-Fi rejoin delay in a fake-clock test.
  const switching = switchConnection(usb!, 'wifi');
  await jest.advanceTimersByTimeAsync(4000);
  const wifi = await switching;
  expect(wifi).toMatchObject({ connection: 'wifi', ssid: car.ssid, passphrase: car.passphrase, keyId: car.keyId });
  expect(CarLink.join).toHaveBeenCalledWith(car.ssid, car.passphrase);
  expect((await loadCars()).cars).toHaveLength(1);
});
it('adds Wi-Fi to an originally USB car only after the saved key is accepted', async () => {
  const usb: CarRecord = { connection: 'usb', usbId: 'ab'.repeat(16), id: car.id, name: car.name,
    keyAlias: car.keyAlias, keyId: car.keyId, protection: car.protection };
  await saveCar(usb, true);
  const resultPromise = switchConnection(usb, 'wifi', { ssid: 'DIRECT-car', passphrase: 'password' });
  await jest.advanceTimersByTimeAsync(4000);
  const result = await resultPromise;
  expect(result).toMatchObject({ connection: 'wifi', address: '172.16.222.1:8080', alternate: { connection: 'usb' } });
  expect(DeviceKey.create).not.toHaveBeenCalled();
});
it('keeps the previous connection when the cable is missing or the car rejects the pairing', async () => {
  jest.mocked(CarLink.openUsb!).mockRejectedValueOnce(new Error('usb-cable'));
  await expect(switchConnection(car, 'usb')).rejects.toThrow('usb-cable');
  expect((await loadCars()).cars[0]).toMatchObject({ connection: 'wifi' });
  jest.mocked(CarLink.request).mockImplementation(async r => ({ status: r.route === '/v1/apps' ? 403 : 200,
    nonce: '02'.repeat(32), body: r.route === '/v1/nonce' ? 'NBT-REQ-USB-1\n' : 'ERR auth\n' }));
  await expect(switchConnection(car, 'usb')).rejects.toThrow('connection-wrong-car');
  expect((await loadCars()).cars[0]).toMatchObject({ connection: 'wifi', ssid: car.ssid });
});
it('a cancelled connection check never changes the saved preference', async () => {
  cancel.cancelled = true;
  await expect(switchConnection(car, 'usb')).rejects.toThrow();
  expect((await loadCars()).cars[0]).toMatchObject({ connection: 'wifi' });
});
