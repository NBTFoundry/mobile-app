// SPDX-License-Identifier: MPL-2.0
import { cableMethod, followCable, forgetCableTry, probeCable } from '../src/car/cableFollow';
import { serialized, whenIdle } from '../src/car/queue';
import { moveConnection, switchConnection } from '../src/car/switchConnection';
import { giveJoinToCable } from '../src/car/transport';
import { Platform } from 'react-native';
import { CarLink } from '../modules/car-link';
import type { CarRecord } from '../src/store/cars';

jest.mock('expo-secure-store', () => ({}));
jest.mock('react-native', () => ({ AppState: { addEventListener: jest.fn() }, Platform: { OS: 'android' } }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));
jest.mock('../src/car/nativeLink', () => ({ linkCode: (e: unknown) => (e instanceof Error ? e.message : 'io') }));
jest.mock('../src/car/switchConnection', () => ({ switchConnection: jest.fn(), moveConnection: jest.fn() }));
jest.mock('../src/car/transport', () => ({ giveJoinToCable: jest.fn(), onJoinWaiting: jest.fn(), setCableFirst: jest.fn() }));
jest.mock('../src/store/cars', () => ({
  ...jest.requireActual('../src/store/cars'), rememberConnection: jest.fn() }));

const wifi = { connection: 'wifi', ssid: 'NBT', passphrase: 'secret', address: '172.16.222.1:8080' } as const;
const usb = { connection: 'usb', usbId: '0'.repeat(32) } as const;
const car = (fields: object) => ({ id: 'c', keyId: 'k', name: 'Car', ...fields }) as unknown as CarRecord;

describe('Following the cable', () => {
  it('goes by cable when plugged in, Wi-Fi or not', () => {
    expect(cableMethod(car(wifi), true)).toBe('usb');
    expect(cableMethod(car({ ...wifi, alternate: usb }), true)).toBe('usb');
    expect(cableMethod(car(usb), true)).toBeUndefined();
  });

  it('goes back to its Wi-Fi when unplugged, only when it has one', () => {
    expect(cableMethod(car({ ...usb, alternate: wifi }), false)).toBe('wifi');
    expect(cableMethod(car(usb), false)).toBeUndefined();
    expect(cableMethod(car(wifi), false)).toBeUndefined();
  });

  it('leaves a desk car alone', () => {
    expect(cableMethod(car({ ...wifi, desk: '10.0.0.2' }), true)).toBeUndefined();
  });

  it('probes the cable on a build without cable events', async () => {
    const link = CarLink as unknown as Record<string, unknown>;
    const openUsb = jest.fn();
    Object.assign(link, { openUsb, usbAvailable: () => true });
    openUsb.mockResolvedValueOnce(`usb:${'0'.repeat(32)}:worker`);
    await expect(probeCable(car({ ...wifi, alternate: usb }))).resolves.toBe(true);
    expect(openUsb).toHaveBeenLastCalledWith(`usb:${'0'.repeat(32)}:worker`);
    openUsb.mockRejectedValueOnce(new Error('usb-cable'));
    await expect(probeCable(car(wifi))).resolves.toBe(false);
    expect(openUsb).toHaveBeenLastCalledWith(null);
    openUsb.mockRejectedValueOnce(new Error('usb-unlock'));
    await expect(probeCable(car(usb))).resolves.toBeUndefined();
    await expect(probeCable(car({ ...wifi, desk: '10.0.0.2' }))).resolves.toBeUndefined();
    link.usbAvailable = () => false;
    await expect(probeCable(car(wifi))).resolves.toBeUndefined();
    expect(openUsb).toHaveBeenCalledTimes(3);
  });

  it('probes on iOS only a car paired by cable', async () => {
    const link = CarLink as unknown as Record<string, unknown>;
    const openUsb = jest.fn().mockRejectedValue(new Error('usb-cable'));
    Object.assign(link, { openUsb, usbAvailable: () => true });
    const platform = Platform as { OS: string };
    platform.OS = 'ios';
    try {
      await expect(probeCable(car(wifi))).resolves.toBeUndefined();
      expect(openUsb).not.toHaveBeenCalled();
      await expect(probeCable(car({ ...usb, alternate: wifi }))).resolves.toBe(false);
      await expect(probeCable(car({ ...wifi, alternate: usb }))).resolves.toBe(false);
      expect(openUsb).toHaveBeenCalledTimes(2);
    } finally {
      platform.OS = 'android';
    }
  });

  it('never switches while an action runs or waits, nor stops one', async () => {
    const switched = switchConnection as jest.Mock;
    switched.mockResolvedValue(car(usb));
    const reload = jest.fn().mockResolvedValue(undefined);
    let finish!: () => void;
    const action = serialized(() => new Promise<void>(resolve => { finish = resolve; }));
    const plugged = car({ ...wifi, id: 'busy' });
    await expect(followCable(plugged, true, reload)).resolves.toBe(false);
    expect(switched).not.toHaveBeenCalled();
    const idle = new Promise<void>(resolve => whenIdle(resolve));
    await new Promise(resolve => setTimeout(resolve, 0));
    finish();
    await action;
    await idle;
    await expect(followCable(plugged, true, reload)).resolves.toBe(true);
    expect(switched).toHaveBeenCalledWith(plugged, 'usb', undefined, undefined, false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("takes the cable at once from an action waiting for the car's Wi-Fi", async () => {
    const give = giveJoinToCable as jest.Mock;
    const moved = car(usb);
    give.mockImplementationOnce((_id: string, move: () => Promise<unknown>) => move());
    (moveConnection as jest.Mock).mockResolvedValue(moved);
    const reload = jest.fn().mockResolvedValue(undefined);
    let finish!: () => void;
    const action = serialized(() => new Promise<void>(resolve => { finish = resolve; }));
    const plugged = car({ ...wifi, id: 'joining' });
    await expect(followCable(plugged, true, reload)).resolves.toBe(true);
    expect(give).toHaveBeenCalledWith('joining', expect.any(Function));
    expect(moveConnection).toHaveBeenCalledWith(plugged, 'usb', { inPlace: true });
    expect(reload).toHaveBeenCalledTimes(1);
    // Tried once for this plugging in: no switch again once the queue is empty.
    await expect(followCable(plugged, true, reload)).resolves.toBe(true);
    expect(give).toHaveBeenCalledTimes(1);
    finish();
    await action;
    expect(switchConnection).not.toHaveBeenCalledWith(plugged, 'usb', undefined, undefined, false);
  });

  it('tries again at the next plugging in, or back in front, after a switch that failed', async () => {
    const switched = switchConnection as jest.Mock;
    switched.mockReset();
    switched.mockResolvedValue(undefined); // the phone was locked: the car stays on its Wi-Fi
    const reload = jest.fn().mockResolvedValue(undefined);
    const plugged = car({ ...wifi, id: 'locked' });
    await expect(followCable(plugged, true, reload)).resolves.toBe(true);
    await expect(followCable(plugged, true, reload)).resolves.toBe(true);
    expect(switched).toHaveBeenCalledTimes(1); // not again while nothing changed
    await expect(followCable(plugged, false, reload)).resolves.toBe(true); // unplugged
    await expect(followCable(plugged, true, reload)).resolves.toBe(true); // plugged in again
    expect(switched).toHaveBeenCalledTimes(2);
    forgetCableTry(); // the app back in front
    await expect(followCable(plugged, true, reload)).resolves.toBe(true);
    expect(switched).toHaveBeenCalledTimes(3);
    expect(reload).not.toHaveBeenCalled();
  });

  it('tells who waits once the queue is empty', async () => {
    const seen: string[] = [];
    whenIdle(() => seen.push('now'));
    expect(seen).toEqual(['now']);
    let finish!: () => void;
    const action = serialized(() => new Promise<void>(resolve => { finish = resolve; }));
    const stop = whenIdle(() => seen.push('dropped'));
    const done = new Promise<void>(resolve => whenIdle(() => { seen.push('later'); resolve(); }));
    stop();
    await new Promise(resolve => setTimeout(resolve, 0));
    finish();
    await action;
    await done;
    expect(seen).toEqual(['now', 'later']);
  });
});
