// SPDX-License-Identifier: MPL-2.0
import {
  checkRecord, clearAllCars, forgetCar, loadCars, rememberApps, rememberHealth, rememberConnection,
  renameCar, savedConnection, saveCar, tightenCarStorage, type CarRecord,
} from '../src/store/cars';

const storage = new Map<string, string>();
let deviceOnly: number | undefined;
const setCalls: { key: string; value: string; options: unknown }[] = [];
jest.mock('expo-secure-store', () => ({
  get WHEN_UNLOCKED_THIS_DEVICE_ONLY() { return deviceOnly; },
  getItemAsync: async (key: string) => storage.get(key) ?? null,
  setItemAsync: async (key: string, value: string, options?: unknown) => {
    setCalls.push({ key, value, options });
    storage.set(key, value);
  },
  deleteItemAsync: async (key: string) => { storage.delete(key); },
}));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));

const car: CarRecord = {
  id: '0123456789abcdef', name: 'My car', ssid: 'DIRECT-car', passphrase: 'password',
  bssid: '02:11:22:33:44:55', address: '172.16.222.1:8080', keyAlias: 'car-0123456789abcdef',
  keyId: 'ab'.repeat(32), protection: 'tee',
};
const apps = [{ id: 'test', version: 'v2', sequence: '2', running: false }];
beforeEach(() => { storage.clear(); setCalls.length = 0; deviceOnly = undefined; });

it('remembers that the car\'s NBT Manager takes patches', () => {
  const manager = { version: '0.59.0', sequence: '59000', formats: [3], packages: [1, 2] };
  expect(checkRecord({ ...car, manager: { ...manager, patches: true } })?.manager).toEqual({ ...manager, patches: true });
  expect(checkRecord({ ...car, manager })?.manager).toEqual(manager);
});
it('preserves a rename when an outstanding application read completes', async () => {
  await saveCar(car, true);
  await Promise.all([renameCar(car.id, 'Renamed'), rememberApps(car.id, apps)]);
  expect((await loadCars()).cars[0]).toMatchObject({ name: 'Renamed', apps });
});
it('preserves fresh applications when a rename completes after a read', async () => {
  await saveCar(car, true);
  await Promise.all([rememberApps(car.id, apps), renameCar(car.id, 'Renamed')]);
  expect((await loadCars()).cars[0]).toMatchObject({ name: 'Renamed', apps });
});
it('never recreates a forgotten pairing when a read or rename completes', async () => {
  await saveCar(car, true);
  const [, remembered, renamed] = await Promise.all([
    forgetCar(car.id), rememberApps(car.id, apps), renameCar(car.id, 'Renamed'),
  ]);
  expect(remembered).toBeUndefined();
  expect(renamed).toBeUndefined();
  expect((await loadCars()).cars).toEqual([]);
  expect(storage.has(`car.${car.id}`)).toBe(false);
});
it('keeps both pairings when storage writes overlap', async () => {
  const other = { ...car, id: 'fedcba9876543210', keyAlias: 'car-fedcba9876543210' };
  await Promise.all([saveCar(car), saveCar(other, true)]);
  const loaded = await loadCars();
  expect(loaded.cars.map(item => item.id)).toEqual([car.id, other.id]);
  expect(loaded.selected).toBe(other.id);
});
it('reads a stored manager from before package formats as NBTMGR1 only', async () => {
  await saveCar(car, true);
  storage.set(`car.${car.id}`, JSON.stringify({ ...car, manager: { version: 'v3', sequence: '3', formats: [1, 2, 3] } }));
  expect((await loadCars()).cars[0]!.manager).toEqual({ version: 'v3', sequence: '3', formats: [1, 2, 3], packages: [1] });
  storage.set(`car.${car.id}`, JSON.stringify({ ...car,
    manager: { version: 'v4', sequence: '4', formats: [3, 4], packages: [1, 2] } }));
  expect((await loadCars()).cars[0]!.manager).toEqual({ version: 'v4', sequence: '4', formats: [3, 4], packages: [1, 2] });
});
it('keeps the head unit a stored manager named', async () => {
  await saveCar(car, true);
  storage.set(`car.${car.id}`, JSON.stringify({ ...car,
    manager: { version: 'v50', sequence: '50', formats: [4], packages: [2], platform: 'qnx6.5-x86' } }));
  expect((await loadCars()).cars[0]!.manager).toEqual({ version: 'v50', sequence: '50', formats: [4], packages: [2],
    platform: 'qnx6.5-x86' });
  storage.set(`car.${car.id}`, JSON.stringify({ ...car,
    manager: { version: 'v50', sequence: '50', formats: [4], packages: [2], platform: 'QNX x86' } }));
  expect((await loadCars()).cars[0]!.manager).toBeUndefined();
});
it('keeps the theme the car showed last, and drops one it cannot read', async () => {
  await saveCar(car, true);
  await rememberApps(car.id, apps, undefined, 'supra');
  expect((await loadCars()).cars[0]!.theme).toBe('supra');
  // A read that did not get the theme (an older manager, a failure) leaves it.
  await rememberApps(car.id, apps);
  expect((await loadCars()).cars[0]!.theme).toBe('supra');
  storage.set(`car.${car.id}`, JSON.stringify({ ...car, theme: 'rolls' }));
  expect((await loadCars()).cars[0]).toMatchObject({ name: 'My car' });
  expect((await loadCars()).cars[0]!.theme).toBeUndefined();
});
it('keeps what was read of the car’s health, part by part, and drops a part it cannot read', async () => {
  await saveCar(car, true);
  await rememberHealth(car.id, { selfTest: { time: 1_700_000_000_000, passed: 12, failed: 1, skipped: 2 } });
  await rememberHealth(car.id, { crashes: { count: 3, seenAt: 1_700_000_100_000 } });
  // An application read between the two leaves it.
  await rememberApps(car.id, apps);
  expect((await loadCars()).cars[0]!.health).toEqual({
    selfTest: { time: 1_700_000_000_000, passed: 12, failed: 1, skipped: 2 }, crashes: { count: 3, seenAt: 1_700_000_100_000 } });
  storage.set(`car.${car.id}`, JSON.stringify({ ...car,
    health: { selfTest: { time: 'now', passed: 1, failed: 0, skipped: 0 }, crashes: { count: 2, seenAt: 5 } } }));
  expect((await loadCars()).cars[0]!.health).toEqual({ crashes: { count: 2, seenAt: 5 } });
  storage.set(`car.${car.id}`, JSON.stringify({ ...car, health: { crashes: { count: -1, seenAt: 5 } } }));
  expect((await loadCars()).cars[0]!.health).toBeUndefined();
});

it('persists USB per car alongside legacy Wi-Fi without inventing network fields', async () => {
  const usb: CarRecord = { connection: 'usb', usbId: 'ab'.repeat(16), id: 'fedcba9876543210',
    name: 'Cable car', keyAlias: 'car-fedcba9876543210', keyId: 'cd'.repeat(32), protection: 'tee' };
  await saveCar(car);
  await saveCar(usb, true);
  const loaded = await loadCars();
  expect(loaded.selected).toBe(usb.id);
  expect(loaded.cars[0]).toMatchObject({ connection: 'wifi', ssid: car.ssid });
  expect(loaded.cars[1]).toEqual(usb);
  expect(checkRecord({ ...usb, ssid: 'unexpected' })).toBeUndefined();
  expect(checkRecord({ ...usb, usbId: 'not-an-identity' })).toBeUndefined();
  expect(checkRecord({ ...car, connection: 'unknown' })).toBeUndefined();
  expect(checkRecord({ ...car, usbId: usb.usbId })).toBeUndefined();
});

it('switches transport without losing the car identity, credentials or concurrent changes', async () => {
  await saveCar(car, true);
  const usb = { connection: 'usb' as const, usbId: 'ab'.repeat(16) };
  await Promise.all([renameCar(car.id, 'Renamed'), rememberConnection(car.id, car.keyId, usb)]);
  let current = (await loadCars()).cars[0]!;
  expect(current).toMatchObject({ ...usb, name: 'Renamed', keyId: car.keyId, keyAlias: car.keyAlias });
  expect(current.ssid).toBeUndefined();
  expect(savedConnection(current, 'wifi')).toMatchObject({ ssid: car.ssid, passphrase: car.passphrase });
  await rememberApps(car.id, apps);
  await rememberConnection(car.id, car.keyId, savedConnection(current, 'wifi')!);
  current = (await loadCars()).cars[0]!;
  expect(current).toMatchObject({ connection: 'wifi', name: 'Renamed', apps, ssid: car.ssid });
  expect(current.usbId).toBeUndefined();
  expect(savedConnection(current, 'usb')).toEqual(usb);
});
it('never restores a forgotten or replaced pairing on a late transport result', async () => {
  await saveCar(car);
  await forgetCar(car.id);
  expect(await rememberConnection(car.id, car.keyId, { connection: 'usb', usbId: 'ab'.repeat(16) })).toBeUndefined();
  await saveCar({ ...car, keyId: 'ef'.repeat(32) });
  expect(await rememberConnection(car.id, car.keyId, { connection: 'usb', usbId: 'ab'.repeat(16) })).toBeUndefined();
});
it('drops malformed, nested and same-method alternates while preserving the original car', () => {
  const usb = { connection: 'usb', usbId: 'ab'.repeat(16) };
  expect(checkRecord({ ...car, alternate: usb })?.alternate).toEqual(usb);
  expect(checkRecord({ ...car, alternate: { ...usb, usbId: 'invalid' } })?.alternate).toBeUndefined();
  expect(checkRecord({ ...car, alternate: car })?.alternate).toBeUndefined();
  expect(checkRecord({ ...car, alternate: { ...usb, alternate: car } })?.alternate).toEqual(usb);
});

it('uses device-only Keychain accessibility when defined and tightens existing records', async () => {
  const rawCar = JSON.stringify(car);
  const rawIndex = JSON.stringify({ ids: [car.id], selected: car.id });
  storage.set(`car.${car.id}`, rawCar);
  storage.set('cars.index', rawIndex);
  deviceOnly = 6;
  await tightenCarStorage();
  expect(storage.get(`car.${car.id}`)).toBe(rawCar);
  expect(storage.get('cars.index')).toBe(rawIndex);
  expect(setCalls).toEqual([
    { key: 'cars.index', value: rawIndex, options: { keychainAccessible: 6 } },
    { key: `car.${car.id}`, value: rawCar, options: { keychainAccessible: 6 } },
  ]);

  setCalls.length = 0;
  await saveCar(car, true);
  await renameCar(car.id, 'Updated');
  await rememberConnection(car.id, car.keyId, { connection: 'usb', usbId: 'ab'.repeat(16) });
  expect(setCalls.length).toBeGreaterThan(0);
  for (const call of setCalls) {
    expect(call.options).toEqual({ keychainAccessible: 6 });
  }
});

it('clears all paired cars and returns the cleared ids', async () => {
  const other = { ...car, id: 'fedcba9876543210', keyAlias: 'car-fedcba9876543210' };
  await saveCar(car);
  await saveCar(other, true);
  expect(await clearAllCars()).toEqual([car.id, other.id]);
  expect(storage.size).toBe(0);
  expect((await loadCars()).cars).toEqual([]);
});
