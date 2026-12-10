// SPDX-License-Identifier: MPL-2.0
/** Android: plugged into the car, the selected car's actions go by cable; unplugged, back to its
 * Wi-Fi. The same pairing either way (switchConnection checks the car on the cable is this one).
 * Absent on iOS. A native build without `usbAttached` (an update on an older build) has no cable
 * events: the cable is probed instead whenever the app comes to the front (Android brings it
 * there when the car's cable is plugged in). iOS has no cable events: it is probed the same way,
 * only for a car paired by cable (the car's connection takes up to 5 s to come). Never while an
 * action runs or waits: the cable is looked at again once they are all done. One exception: an
 * action waiting for the car's Wi-Fi gives that join up for the cable at once (a car out of Wi-Fi
 * range held the cable back for up to 2 minutes per action, 9 Dec) and goes on by cable. And an
 * action that starts while the cable is in goes by cable whatever the saved choice (cableFirst:
 * Connect went by Wi-Fi with the cable in, 10 Dec). */
import { useEffect, useEffectEvent } from 'react';
import { AppState, Platform } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { loadCars, rememberConnection, savedConnection, type CarRecord } from '../store/cars';
import { linkCode } from './nativeLink';
import { busy, serialized, whenIdle } from './queue';
import { moveConnection, switchConnection } from './switchConnection';
import { giveJoinToCable, onJoinWaiting, setCableFirst } from './transport';

/** What `car` should use now the car's cable is `attached`, if it should change. */
export function cableMethod(car: CarRecord, attached: boolean): 'usb' | 'wifi' | undefined {
  if (car.desk) return undefined;
  if (attached && car.connection !== 'usb') return 'usb';
  if (!attached && car.connection === 'usb' && savedConnection(car, 'wifi')) return 'wifi';
  return undefined;
}

/** The last change tried, per car and cable state: a failed switch is not tried again until the
 * cable comes or goes, or the app comes back to the front (the phone unlocked meanwhile). */
let tried = '';
/** Forgets the change tried: the next look tries again. */
export function forgetCableTry(): void { tried = ''; }

/** Reloads the cars shown once an action moved one to its cable (useCableFollow sets it). */
let reloadShown: (() => Promise<unknown>) | undefined;

/** An action starting while the car's cable is in goes by cable (transport.ts): the car moves to
 * it first, in the action's turn. Undefined when it is not this car's cable or it does not answer. */
async function cableFirst(car: { id: string }): Promise<CarRecord | undefined> {
  const current = (await loadCars()).cars.find(c => c.id === car.id);
  if (!current || current.desk || current.connection === 'usb') return undefined;
  try {
    const moved = await moveConnection(current, 'usb', { inPlace: true });
    tried = `${current.id}:in`;
    void reloadShown?.();
    return moved;
  } catch {
    return undefined;
  }
}
setCableFirst(cableFirst);

/** Moves `car` to the cable's state; false when an action runs or waits, and nothing changed. */
export async function followCable(car: CarRecord, attached: boolean, reload: () => Promise<unknown>): Promise<boolean> {
  const method = cableMethod(car, attached);
  const key = `${car.id}:${attached ? 'in' : 'out'}`;
  if (!method) {
    // Nothing to change (a failed switch left the car on its Wi-Fi, then the cable went):
    // the next plugging in tries again.
    if (tried.startsWith(`${car.id}:`)) tried = '';
    return true;
  }
  if (tried === key) return true;
  if (busy()) {
    const moved = method === 'usb'
      ? giveJoinToCable(car.id, () => moveConnection(car, 'usb', { inPlace: true })) : undefined;
    if (!moved) return false;
    tried = key;
    if (await moved) await reload();
    return true;
  }
  tried = key;
  if (method === 'usb') {
    // Not first: it never stops an action queued meanwhile.
    if (await switchConnection(car, 'usb', undefined, undefined, false)) await reload();
    return true;
  }
  // Unplugged: its Wi-Fi again, joined at the next action.
  if (await rememberConnection(car.id, car.keyId, savedConnection(car, 'wifi')!)) await reload();
  return true;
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
 * comes back to the foreground, when an action starts waiting for its Wi-Fi, and once the
 * actions under way are done. */
export function useCableFollow(car: CarRecord | undefined, reload: () => Promise<unknown>): void {
  const look = useEffectEvent(async (attached?: boolean): Promise<boolean> => {
    if (!car) return true;
    if (!CarLink.usbAttached) {
      if (busy()) return false;
      const now = await probeCable(car);
      return now === undefined || followCable(car, now, reload);
    }
    return followCable(car, attached ?? CarLink.usbAttached(), reload);
  });
  useEffect(() => { reloadShown = reload; }, [reload]);
  useEffect(() => {
    let gone = false;
    let stopWaiting = () => {};
    const run = (attached?: boolean) => {
      stopWaiting();
      void look(attached).then(done => {
        if (!done && !gone) stopWaiting = whenIdle(() => run());
      }, () => undefined);
    };
    run();
    // A plugging in, or the app back in front (unlocked since), tries again what failed.
    const cable = CarLink.usbAttached
      ? CarLink.addListener('onUsb', event => { forgetCableTry(); run(event.attached); }) : undefined;
    const app = AppState.addEventListener('change', state => {
      if (state === 'active') { forgetCableTry(); run(); }
    });
    // A join that starts with the cable already in gives way to it too.
    const joins = CarLink.usbAttached ? onJoinWaiting(carId => { if (carId === car?.id) run(); }) : undefined;
    return () => { gone = true; stopWaiting(); cable?.remove(); app.remove(); joins?.(); };
  }, [car?.id, car?.connection]);
}
