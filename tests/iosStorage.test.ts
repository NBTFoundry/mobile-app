// SPDX-License-Identifier: MPL-2.0
/** iOS first-start Keychain cleanup, upgrade migration, and backup exclusion. */
import { Platform } from 'react-native';
import { CarLink } from '../modules/car-link';
import { DeviceKey } from '../modules/device-key';
import { loadCars, saveCar, type CarRecord } from '../src/store/cars';
import { prepareIosStorage } from '../src/store/iosStorage';

const storage = new Map<string, string>();
const setCalls: { key: string; options: unknown }[] = [];
const files = new Map<string, string>();
const dirs = new Set<string>();

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
  getItemAsync: async (key: string) => storage.get(key) ?? null,
  setItemAsync: async (key: string, value: string, options?: unknown) => {
    setCalls.push({ key, options });
    storage.set(key, value);
  },
  deleteItemAsync: async (key: string) => { storage.delete(key); },
}));
jest.mock('expo-file-system', () => {
  const join = (parent: { uri: string } | string, name: string) =>
    `${typeof parent === 'string' ? parent : parent.uri}/${name}`;
  class Directory {
    uri: string;
    constructor(parent: { uri: string } | string, name: string) { this.uri = join(parent, name); }
    get exists() { return dirs.has(this.uri); }
    create() { dirs.add(this.uri); }
  }
  class File {
    uri: string;
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = name === undefined ? String(parent) : join(parent, name);
    }
    get exists() { return files.has(this.uri); }
    async write(text: string) { files.set(this.uri, text); }
  }
  return { Directory, File, Paths: { document: 'file:///sandbox/Documents' } };
});
jest.mock('../modules/car-link', () => ({ CarLink: { excludeFromBackup: jest.fn() } }));
jest.mock('../modules/device-key', () => ({
  DeviceKey: {
    remove: jest.fn(async (_alias: string) => undefined),
    removeAll: jest.fn(async () => undefined),
  },
}));

const carLinkMock = CarLink as unknown as { excludeFromBackup?: jest.Mock<void, [string]> };
const deviceKeyMock = DeviceKey as unknown as {
  remove: jest.Mock<Promise<void>, [string]>;
  removeAll?: jest.Mock<Promise<void>, []>;
};
const platformMock = Platform as unknown as { OS: 'ios' | 'android' };

const car: CarRecord = {
  id: '0123456789abcdef', name: 'My BMW', ssid: 'DIRECT-car', passphrase: 'password',
  address: '172.16.222.1:8080', keyAlias: 'car-0123456789abcdef',
  keyId: 'ab'.repeat(32), protection: 'strongbox',
};

beforeEach(() => {
  storage.clear();
  setCalls.length = 0;
  files.clear();
  dirs.clear();
  platformMock.OS = 'ios';
  carLinkMock.excludeFromBackup = jest.fn();
  deviceKeyMock.remove = jest.fn(async (_alias: string) => undefined);
  deviceKeyMock.removeAll = jest.fn(async () => undefined);
});

it('wipes leftover Keychain cars, keys and Home Assistant token on a fresh iOS install and writes the marker', async () => {
  await saveCar(car, true);
  storage.set('ha.settings', '{"url":"https://ha.example.com","on":true}');
  storage.set('ha.token', 'x'.repeat(40));
  setCalls.length = 0;

  await prepareIosStorage();

  expect((await loadCars()).cars).toEqual([]);
  expect(storage.size).toBe(0);
  expect(deviceKeyMock.remove).toHaveBeenCalledWith(`car-${car.id}`);
  expect(deviceKeyMock.removeAll).toHaveBeenCalledTimes(1);
  expect(files.get('file:///sandbox/Documents/install.marker')).toBe('1');
  expect(carLinkMock.excludeFromBackup).toHaveBeenCalledWith('file:///sandbox/Documents');
  expect(carLinkMock.excludeFromBackup).toHaveBeenCalledWith('file:///sandbox/Documents/install.marker');
});

it('preserves and tightens paired cars on upgrade from an earlier iOS build', async () => {
  storage.set('cars.index', JSON.stringify({ ids: [car.id], selected: car.id }));
  storage.set(`car.${car.id}`, JSON.stringify(car));
  files.set('file:///sandbox/Documents/preferences.json', '{}');
  dirs.add('file:///sandbox/Documents/library');

  await prepareIosStorage();

  expect((await loadCars()).cars).toHaveLength(1);
  expect(deviceKeyMock.remove).not.toHaveBeenCalled();
  expect(deviceKeyMock.removeAll).not.toHaveBeenCalled();
  expect(setCalls).toEqual([
    { key: 'cars.index', options: { keychainAccessible: 6 } },
    { key: `car.${car.id}`, options: { keychainAccessible: 6 } },
  ]);
  expect(files.get('file:///sandbox/Documents/install.marker')).toBe('1');
  expect(carLinkMock.excludeFromBackup).toHaveBeenCalledWith('file:///sandbox/Documents/library');
});

it('leaves cars untouched when the install marker is already present', async () => {
  await saveCar(car, true);
  setCalls.length = 0;
  files.set('file:///sandbox/Documents/install.marker', '1');

  await prepareIosStorage();

  expect((await loadCars()).cars).toHaveLength(1);
  expect(setCalls).toEqual([]);
  expect(deviceKeyMock.remove).not.toHaveBeenCalled();
  expect(deviceKeyMock.removeAll).not.toHaveBeenCalled();
  expect(carLinkMock.excludeFromBackup).toHaveBeenCalledWith('file:///sandbox/Documents');
  expect(carLinkMock.excludeFromBackup).toHaveBeenCalledWith('file:///sandbox/Documents/install.marker');
});

it('handles older native iOS builds without excludeFromBackup or removeAll', async () => {
  delete carLinkMock.excludeFromBackup;
  delete deviceKeyMock.removeAll;
  await saveCar(car, true);

  await expect(prepareIosStorage()).resolves.toBeUndefined();
  expect((await loadCars()).cars).toEqual([]);
  expect(deviceKeyMock.remove).toHaveBeenCalledWith(`car-${car.id}`);
  expect(files.get('file:///sandbox/Documents/install.marker')).toBe('1');
});

it('does nothing on Android', async () => {
  platformMock.OS = 'android';
  await saveCar(car, true);
  setCalls.length = 0;

  await prepareIosStorage();

  expect((await loadCars()).cars).toHaveLength(1);
  expect(files.size).toBe(0);
  expect(carLinkMock.excludeFromBackup).not.toHaveBeenCalled();
  expect(deviceKeyMock.removeAll).not.toHaveBeenCalled();
});
