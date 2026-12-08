// SPDX-License-Identifier: MPL-2.0
/** Android: plugged into the car, the selected car's actions go by cable; unplugged, back to its
 * Wi-Fi. The same pairing either way (switchConnection checks the car on the cable is this one).
 * Absent on iOS and on native builds without `usbAttached` (an update on an older build). */
import { useEffect, useEffectEvent } from 'react';
import { AppState } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { rememberConnection, savedConnection, type CarRecord } from '../store/cars';
import { switchConnection } from './switchConnection';

/** What `car` should use now the car's cable is `attached`, if it should change. */
export function cableMethod(car: CarRecord, attached: boolean): 'usb' | 'wifi' | undefined {
  if (car.desk) return undefined;
  if (attached && car.connection !== 'usb') return 'usb';
  if (!attached && car.connection === 'usb' && savedConnection(car, 'wifi')) return 'wifi';
  return undefined;
}

/** The last change tried, per car and cable state: a failed switch is not tried again until the
 * cable comes or goes. */
let tried = '';

export async function followCable(car: CarRecord, attached: boolean, reload: () => Promise<unknown>): Promise<void> {
  const method = cableMethod(car, attached);
  const key = `${car.id}:${attached ? 'in' : 'out'}`;
  if (!method || tried === key) return;
  tried = key;
  if (method === 'usb') {
    if (await switchConnection(car, 'usb')) await reload();
    return;
  }
  // Unplugged: its Wi-Fi again, joined at the next action.
  if (await rememberConnection(car.id, car.keyId, savedConnection(car, 'wifi')!)) await reload();
}

/** Follows the cable for the selected car: now, when it is plugged in or out, when the app
 * comes back to the foreground. */
export function useCableFollow(car: CarRecord | undefined, reload: () => Promise<unknown>): void {
  const check = useEffectEvent((attached?: boolean) => {
    const now = attached ?? CarLink.usbAttached?.();
    if (car && now !== undefined) void followCable(car, now, reload).catch(() => undefined);
  });
  useEffect(() => {
    if (!CarLink.usbAttached) return undefined;
    check();
    const cable = CarLink.addListener('onUsb', event => check(event.attached));
    const app = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => { cable.remove(); app.remove(); };
  }, [car?.id, car?.connection]);
}
