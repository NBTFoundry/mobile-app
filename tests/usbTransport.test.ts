// SPDX-License-Identifier: MPL-2.0
import { onCarNetwork, releaseCarNetwork, sessions } from '../src/car/transport';
import { CarLink } from '../modules/car-link';
import { bodyDigest, canonicalText } from '../src/protocol/signing';
import { nativeLink } from '../src/car/nativeLink';
import { CarSession, Stop, type Link } from '../src/protocol/session';
import { parseStatus } from '../src/protocol/replies';
import type { CarRecord } from '../src/store/cars';
import { SoftwareKey, verifyWith } from './support/softwareKey';

jest.mock('../src/car/messages', () => ({ describeError: (e: Error) => e.message }));
jest.mock('expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => undefined }));
jest.mock('react-native', () => ({ AppState: { addEventListener: jest.fn() }, Platform: { OS: 'android' },
  PermissionsAndroid: { request: jest.fn(), PERMISSIONS: {}, RESULTS: { GRANTED: 'granted' } } }));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: jest.fn(), deactivateKeepAwake: jest.fn() }));
jest.mock('../modules/car-link', () => ({ CarLink: { addListener: jest.fn(), openUsb: jest.fn(), closeUsb: jest.fn(),
  request: jest.fn(), cancel: jest.fn(), usbAvailable: () => true, release: jest.fn(), join: jest.fn(), setDeskIp: jest.fn() } }));
jest.mock('../modules/device-key', () => ({ DeviceKey: {} }));
const usb: CarRecord = { connection: 'usb', usbId: 'ab'.repeat(16), id: '0123456789abcdef', name: 'USB',
  keyAlias: 'car-0123456789abcdef', keyId: 'cd'.repeat(32), protection: 'tee' };
const target = `usb:${usb.usbId}:worker`;
afterEach(() => { releaseCarNetwork(); jest.clearAllMocks(); });

it('opens only the saved cable target for every operation and never asks for Wi-Fi', async () => {
  const { PermissionsAndroid } = jest.requireMock('react-native');
  jest.mocked(CarLink.openUsb!).mockResolvedValue(target);
  const operation = jest.fn(async () => 'done');
  expect(await onCarNetwork(usb, operation)).toBe('done');
  expect(CarLink.openUsb).toHaveBeenCalledWith(target);
  expect(CarLink.join).not.toHaveBeenCalled();
  expect(CarLink.setDeskIp).not.toHaveBeenCalled();
  expect(PermissionsAndroid.request).not.toHaveBeenCalled();
  expect(sessions(usb).worker.host).toBe(target);
  expect(operation).toHaveBeenCalledTimes(1);
});
it('a missing cable or wrong-car error never executes the operation or falls back', async () => {
  for (const code of ['usb-cable', 'usb-wrong-car', 'usb-unlock']) {
    jest.mocked(CarLink.openUsb!).mockRejectedValue(new Error(code));
    const operation = jest.fn();
    await expect(onCarNetwork(usb, operation)).rejects.toThrow(code);
    expect(operation).not.toHaveBeenCalled();
    expect(CarLink.join).not.toHaveBeenCalled();
  }
});
it('retries an interrupted USB open before sending the operation', async () => {
  jest.mocked(CarLink.openUsb!).mockRejectedValueOnce(new Error('usb-lost'))
    .mockResolvedValueOnce(target);
  const operation = jest.fn(async () => 'done');
  await expect(onCarNetwork(usb, operation)).resolves.toBe('done');
  expect(CarLink.openUsb).toHaveBeenCalledTimes(2);
  expect(CarLink.openUsb).toHaveBeenNthCalledWith(2, target);
  expect(operation).toHaveBeenCalledTimes(1);
});
it.each(['dial', 'accept'])('signs the same requests on an established %s stream', async () => {
  const key = new SoftwareKey();
  const nonce = '01'.repeat(32);
  const seen: string[] = [];
  const link: Link = { async request(r) {
    seen.push(r.route);
    if (r.route === '/v1/nonce') return { status: 200, nonce, body: 'NBT-REQ-USB-1\n' };
    const canonical = canonicalText(r.method, r.route, r.host, r.headers['X-NBT-Nonce']!, 0, bodyDigest(new Uint8Array()));
    expect(verifyWith(key.publicKey, canonical, r.headers['X-NBT-Signature']!)).toBe(true);
    expect(verifyWith(key.publicKey, canonical.replace('NBT-REQ-USB-1', 'NBT-REQ-1'), r.headers['X-NBT-Signature']!)).toBe(false);
    return { status: 200, nonce, body: 'APPS\t0\n' };
  } };
  const session = new CarSession(link, key, target);
  expect((await session.ok('/v1/apps')).body).toBe('APPS\t0\n');
  expect(seen).toEqual(['/v1/nonce', '/v1/apps']);
});
it('accepts a USB identity only on a successful paired status', () => {
  expect(parseStatus(`STATUS\tpaired\tPhone paired\nUSB\t${target}\n`).usb).toBe(target);
  expect(() => parseStatus(`STATUS\twaiting\tWaiting\nUSB\t${target}\n`)).toThrow();
});

it('matches the USB signing fixture in Manager PROTOCOL.md', () => {
  const text = canonicalText('GET', '/v1/apps', 'usb:0123456789abcdef0123456789abcdef:worker',
    '0'.repeat(64), 0, bodyDigest(new Uint8Array()));
  expect(bodyDigest(new TextEncoder().encode(text))).toBe('59e1cdb9a7afb4acab4b209164d320ef3456fe839b1824f8c464bb1f8221b155');
});

it('Stop closes a USB channel immediately even while native I/O is waiting', async () => {
  const stop = new Stop();
  jest.mocked(CarLink.request).mockImplementationOnce(async () => {
    stop.stop();
    throw new Error('usb-lost');
  });
  await expect(nativeLink.request({ host: target, method: 'POST', route: '/v1/upload', headers: {}, stop }))
    .rejects.toThrow('stopped');
  expect(CarLink.cancel).toHaveBeenCalled();
  expect(CarLink.closeUsb).toHaveBeenCalled();
});
