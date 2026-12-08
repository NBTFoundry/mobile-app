// SPDX-License-Identifier: MPL-2.0
/** Android: plugged into the car, the selected car's actions go by cable; unplugged, back to its
 * Wi-Fi. The same pairing either way (switchConnection checks the car on the cable is this one).
 * Absent on iOS. A native build without `usbAttached` (an update on an older build) has no cable
 * events: the cable is probed instead whenever the app comes to the front (Android brings it
 * there when the car's cable is plugged in). iOS has no cable events: it is probed the same way,
 * only for a car paired by cable (the car's connection takes up to 5 s to come). */
import { useEffect, useEffectEvent } from 'react';
import { AppState, Platform } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { rememberConnection, savedConnection, type CarRecord } from '../store/cars';
import { linkCode } from './nativeLink';
import { serialized } from './queue';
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

/** Whether the car's cable is plugged in, asked of an older native build by opening it: no cable
 * fails at once (`usb-cable`); an open stream answers at once. Anything else (the phone locked,
 * the permission refused, another car on the cable) is not known: nothing changes. In the
 * actions' queue, so it never meets an action using the cable. */
export function probeCable(car: CarRecord): Promise<boolean | undefined> {
  const openUsb = CarLink.openUsb;
  if (car.desk || !openUsb || !CarLink.usbAvailable?.()) return Promise.resolve(undefined);
  const usbId = savedConnection(car, 'usb')?.usbId;
  if (Platform.OS !== 'android' && (Platform.OS !== 'ios' || !usbId)) return Promise.resolve(undefined);
  return serialized(async () => {
    try {
      await openUsb(usbId ? `usb:${usbId}:worker` : null);
      return true;
    } catch (error) {
      return linkCode(error) === 'usb-cable' ? false : undefined;
    }
  });
}

/** Follows the cable for the selected car: now, when it is plugged in or out, when the app
 * comes back to the foreground. */
export function useCableFollow(car: CarRecord | undefined, reload: () => Promise<unknown>): void {
  const check = useEffectEvent((attached?: boolean) => {
    const now = attached ?? CarLink.usbAttached?.();
    if (car && now !== undefined) void followCable(car, now, reload).catch(() => undefined);
  });
  const probe = useEffectEvent(() => {
    if (!car) return;
    void probeCable(car).then(now => (now === undefined ? undefined : followCable(car, now, reload)))
      .catch(() => undefined);
  });
  useEffect(() => {
    if (!CarLink.usbAttached) {
      probe();
      const app = AppState.addEventListener('change', state => { if (state === 'active') probe(); });
      return () => app.remove();
    }
    check();
    const cable = CarLink.addListener('onUsb', event => check(event.attached));
    const app = AppState.addEventListener('change', state => { if (state === 'active') check(); });
    return () => { cable.remove(); app.remove(); };
  }, [car?.id, car?.connection]);
}
