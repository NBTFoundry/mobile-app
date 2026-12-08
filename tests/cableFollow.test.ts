// SPDX-License-Identifier: MPL-2.0
import { cableMethod } from '../src/car/cableFollow';
import type { CarRecord } from '../src/store/cars';

jest.mock('expo-secure-store', () => ({}));
jest.mock('react-native', () => ({ AppState: { addEventListener: jest.fn() } }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));
jest.mock('../src/car/switchConnection', () => ({ switchConnection: jest.fn() }));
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
});
