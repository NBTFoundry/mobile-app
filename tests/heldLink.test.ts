// SPDX-License-Identifier: MPL-2.0
/** A read behind the screens (the Home Assistant forward) goes only over a link the app holds
 * already: it never joins the car's Wi-Fi or opens its cable, and never keeps the link longer. */
import { AppState } from 'react-native';
import { CarLink } from '../modules/car-link';
import { currentConnection } from '../src/car/connection';
import { IDLE_RELEASE_MS } from '../src/car/networkHold';
import { onCarNetwork, onHeldLink, releaseCarNetwork } from '../src/car/transport';
import type { CarRecord } from '../src/store/cars';
import { notedFaults } from '../src/store/faults';

jest.mock('../src/car/messages', () => ({ describeError: (e: Error) => e.message }));
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
jest.mock('react-native', () => ({ AppState: { addEventListener: jest.fn() }, Platform: { OS: 'android', Version: 34 },
  PermissionsAndroid: { request: jest.fn(async () => 'granted'), PERMISSIONS: {}, RESULTS: { GRANTED: 'granted' } } }));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: jest.fn(), deactivateKeepAwake: jest.fn() }));
jest.mock('../modules/car-link', () => ({ CarLink: { addListener: jest.fn(), openUsb: jest.fn(), closeUsb: jest.fn(),
  request: jest.fn(), cancel: jest.fn(), usbAvailable: () => true, release: jest.fn(), join: jest.fn(), setDeskIp: jest.fn() } }));
jest.mock('../modules/device-key', () => ({ DeviceKey: {} }));

/** transport.ts follows the app's state from its import on. */
const onAppState = jest.mocked(AppState.addEventListener).mock.calls[0]![1] as (state: string) => void;

const common = { keyAlias: 'car-0123456789abcdef', keyId: 'cd'.repeat(32), protection: 'tee' as const };
const wifi: CarRecord = { ...common, id: '0123456789abcdef', name: 'Wi-Fi', ssid: 'DIRECT-car', passphrase: 'password',
  address: '172.16.222.1:8080' };
const usb: CarRecord = { ...common, id: '0123456789abcdef', name: 'USB', connection: 'usb', usbId: 'ab'.repeat(16) };
const otherCar: CarRecord = { ...wifi, id: 'fedcba9876543210', ssid: 'DIRECT-other' };

beforeEach(() => {
  jest.useFakeTimers();
  jest.mocked(CarLink.join).mockResolvedValue('172.16.222.1');
  jest.mocked(CarLink.openUsb!).mockResolvedValue(`usb:${usb.usbId}:worker`);
});
afterEach(() => {
  onAppState('active');
  releaseCarNetwork();
  jest.useRealTimers();
});

it('reads nothing and links nothing without a link held', async () => {
  const run = jest.fn(async () => 'read');
  expect(currentConnection().state).toBe('none');
  for (const car of [wifi, usb]) expect(await onHeldLink(car, run)).toBeUndefined();
  expect(run).not.toHaveBeenCalled();
  expect(CarLink.join).not.toHaveBeenCalled();
  expect(CarLink.openUsb).not.toHaveBeenCalled();
});

it('reads over the Wi-Fi an action joined, and the link goes when the action’s hold ends', async () => {
  // A join waits 3 s after the previous test let a network go.
  const joined = onCarNetwork(wifi, async () => undefined);
  await jest.advanceTimersByTimeAsync(3000);
  await joined;
  expect(CarLink.join).toHaveBeenCalledTimes(1);
  const run = jest.fn(async (car: CarRecord) => car.name);
  await jest.advanceTimersByTimeAsync(IDLE_RELEASE_MS - 60_000);
  expect(await onHeldLink(wifi, run)).toBe('Wi-Fi');
  expect(CarLink.setDeskIp).toHaveBeenLastCalledWith(null);
  // Not another car's link, nor this car's by another way.
  expect(await onHeldLink(otherCar, run)).toBeUndefined();
  expect(await onHeldLink(usb, run)).toBeUndefined();
  expect(run).toHaveBeenCalledTimes(1);
  // Reads do not move the release: 5 minutes after the action, not after the read.
  await jest.advanceTimersByTimeAsync(59_000);
  expect(CarLink.release).not.toHaveBeenCalled();
  expect(await onHeldLink(wifi, run)).toBe('Wi-Fi');
  await jest.advanceTimersByTimeAsync(1000);
  expect(CarLink.release).toHaveBeenCalledTimes(1);
  expect(await onHeldLink(wifi, run)).toBeUndefined();
  expect(CarLink.join).toHaveBeenCalledTimes(1);
});

it('reads over the cable an action opened, never in the background', async () => {
  await onCarNetwork(usb, async () => undefined);
  const run = jest.fn(async () => 'read');
  expect(await onHeldLink(usb, run)).toBe('read');
  expect(await onHeldLink(wifi, run)).toBeUndefined();
  onAppState('background');
  expect(await onHeldLink(usb, run)).toBeUndefined();
  expect(run).toHaveBeenCalledTimes(1);
  expect(CarLink.openUsb).toHaveBeenCalledTimes(1);
});

it('notes why iOS could not join, for a report, and still says the fixed text', async () => {
  const native = (text: string) => new Error(`Call to function 'CarLink.join' has been rejected.\n→ Caused by: ${text}`);
  jest.mocked(CarLink.join).mockRejectedValueOnce(native('ios-hotspot-8 join-failed'))
    .mockRejectedValueOnce(native('no-address join-failed'));
  const failed = expect(onCarNetwork(wifi, async () => undefined)).rejects.toMatchObject({ code: 'join-failed' });
  await jest.advanceTimersByTimeAsync(4000);
  await failed;
  expect(notedFaults().map(fault => fault.text)).toEqual(['join-failed: ios-hotspot-8', 'join-failed: no-address']);
  // Older native code says none, and nothing else of its text is kept.
  jest.mocked(CarLink.join).mockRejectedValueOnce(native('join-failed')).mockRejectedValueOnce(native('DIRECT-car join-failed'));
  const again = expect(onCarNetwork(wifi, async () => undefined)).rejects.toMatchObject({ code: 'join-failed' });
  await jest.advanceTimersByTimeAsync(4000);
  await again;
  expect(notedFaults()).toHaveLength(2);
});
