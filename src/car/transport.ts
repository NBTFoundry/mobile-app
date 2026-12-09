// SPDX-License-Identifier: MPL-2.0
/** One selected connection per car. All operations share this lifetime and session seam. */
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { realWait } from '../protocol/actions';
import { atCarIp, listenerHosts } from '../protocol/opening';
import { CarSession, LinkError } from '../protocol/session';
import { updateActivity } from '../store/activity';
import type { CarRecord } from '../store/cars';
import { t } from '../i18n';
import { setActiveRequestCar, setConnection } from './connection';
import { describeError } from './messages';
import { deviceSigner, nativeLink, linkCode } from './nativeLink';
import { serialized } from './queue';
import { IDLE_RELEASE_MS, releaseDelay } from './networkHold';
const KEEP_AWAKE = 'nbt-car-action';
/** Android asks here; another system asks by itself when the Wi-Fi is joined. */
async function wifiPermission(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const permission = Number(Platform.Version) >= 33
    ? 'android.permission.NEARBY_WIFI_DEVICES' as const
    : PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION;
  if (await PermissionsAndroid.request(permission) !== PermissionsAndroid.RESULTS.GRANTED) {
    throw new LinkError('permission');
  }
}

type Network = ({ connection?: 'wifi'; ssid: string; passphrase: string; desk?: string }
  | { connection: 'usb'; usbId: string; ssid?: never; desk?: never }) & { id?: string };
let cableCar: string | undefined;
export const currentCarIp = () => carIp;

/** The car's address on the network the last join gave ('' unknown): requests go there. */
let carIp = '';

/** When the app last let go of the car's network (ms since epoch). */
let releasedAt = 0;
/** Seen in the car (dev45): a join right after pairing released the network got no
 * network for 60 s, the same join a minute later worked. Rejoins wait this long. */
const REJOIN_PAUSE_MS = 3000;
const cableHeldInBackground = Platform.OS === 'android';
let running = 0;
let releaseRequested = false;
/** When the app went to the background (ms since epoch), 0 while in the foreground. */
let backgroundSince = 0;
/** A join is waiting for Android to bring up a car's network. */
let joining = false;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

/** Lets go of the car's network unless an action is using it. */
export function releaseCarNetwork(): void {
  if (running) { releaseRequested = true; return; }
  releaseRequested = false;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = undefined;
  CarLink.release();
  CarLink.closeUsb?.();
  cableCar = undefined;
  releasedAt = Date.now();
  carIp = '';
  setConnection({ state: 'none' });
}

/** Lets go of the car's network after `ms`, unless an action takes it first. */
function releaseLater(ms: number): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = ms > 0 ? setTimeout(releaseCarNetwork, ms) : undefined;
  if (ms <= 0) releaseCarNetwork();
}

// In the background the network is kept BACKGROUND_RELEASE_MS (networkHold.ts). If Android
// pauses the app meanwhile, the timer runs late and the release happens when it resumes.
AppState.addEventListener('change', state => {
  if (state === 'background') {
    backgroundSince = Date.now();
    // iOS stops the app's cable listener in the background. Android keeps the cable as it keeps
    // Wi-Fi: saving a log through another app must not cut the link (released with the network).
    if (!cableHeldInBackground) {
      CarLink.closeUsb?.();
      if (cableCar) { cableCar = undefined; setConnection({ state: 'none', method: 'usb' }); }
    }
    if (!running) releaseLater(releaseDelay(backgroundSince, backgroundSince));
  } else if (state === 'active' && backgroundSince) {
    const away = releaseDelay(backgroundSince, Date.now());
    backgroundSince = 0;
    if (!running) releaseLater(away > 0 ? IDLE_RELEASE_MS : 0);
  }
});

async function joinCar(car: Extract<Network, { connection?: 'wifi' }>, onRetry: () => void): Promise<void> {
  setConnection({ state: 'joining', ssid: car.ssid, carId: car.id });
  const pause = releasedAt + REJOIN_PAUSE_MS - Date.now();
  if (pause > 0) await realWait(pause);
  joining = true;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        carIp = await CarLink.join(car.ssid, car.passphrase);
        setConnection({ state: 'connected', ssid: car.ssid, carId: car.id });
        return;
      } catch (error) {
        const code = linkCode(error);
        if (code !== 'join-failed' || attempt > 0) {
          const failure = new LinkError(code);
          setConnection({ state: 'none', ssid: car.ssid, carId: car.id, problem: describeError(failure) });
          throw failure;
        }
        onRetry();
      }
    }
  } finally {
    joining = false;
  }
}

/** Ends a join in progress (it fails with `cancelled`) so that a pairing need not wait for it. */
export function interruptJoin(): void {
  if (!joining) return;
  CarLink.release();
  releasedAt = Date.now();
}

/** Joins the car's Wi-Fi ahead of an action, so that actions start at once. */
export function connectCar(car: CarRecord): Promise<void> {
  if (car.desk) return Promise.resolve();
  return serialized(turn => (turn.stillWanted() ? onCarNetwork(car, async () => undefined) : Promise.resolve()))
    .catch(error => setConnection({ state: 'none', method: car.connection === 'usb' ? 'usb' : 'wifi',
      carId: car.id, problem: describeError(error) }));
}

export async function onCarNetwork<T>(car: Network, run: () => Promise<T>, id?: number): Promise<T> {
  await activateKeepAwakeAsync(KEEP_AWAKE);
  running++;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = undefined;
  try {
    if (car.connection === 'usb') {
      if (!cableHeldInBackground && AppState.currentState === 'background') throw new LinkError('cancelled');
      if (!CarLink.openUsb || !CarLink.usbAvailable?.()) throw new LinkError('usb-unavailable');
      setConnection({ state: 'joining', method: 'usb', carId: car.id });
      if (cableCar && cableCar !== car.usbId) CarLink.closeUsb?.();
      const target = `usb:${car.usbId}:worker`;
      try {
        await CarLink.openUsb(target);
      } catch (error) {
        const code = linkCode(error);
        if (code !== 'usb-lost') throw new LinkError(code);
        // A re-enumeration can invalidate the descriptor while opening it.
        // Retry before sending any car request.
        await realWait(750);
        if (!cableHeldInBackground && backgroundSince) throw new LinkError('cancelled');
        try { await CarLink.openUsb(target); }
        catch (retryError) { throw new LinkError(linkCode(retryError)); }
      }
      cableCar = car.usbId;
      setConnection({ state: 'connected', method: 'usb', carId: car.id });
    } else {
      if (cableCar) { CarLink.closeUsb?.(); cableCar = undefined; }
      CarLink.setDeskIp(car.desk ?? null);
      if (!car.desk) {
        await wifiPermission();
        await joinCar(car, () => {
          if (id !== undefined) updateActivity(id, { detail: t('common.connecting') });
        });
      }
    }
    if (id !== undefined) updateActivity(id, { detail: t('common.connected') });
    setActiveRequestCar(car.id);
    return await run();
  } catch (error) {
    if (car.connection === 'usb') {
      CarLink.closeUsb?.(); cableCar = undefined;
      setConnection({ state: 'none', method: 'usb', carId: car.id, problem: describeError(error) });
    }
    throw error;
  } finally {
    running--;
    if (running === 0) setActiveRequestCar(undefined);
    deactivateKeepAwake(KEEP_AWAKE);
    // In the background: what is left of BACKGROUND_RELEASE_MS; otherwise the idle delay.
    releaseLater(releaseRequested ? 0 : releaseDelay(backgroundSince, Date.now()));
  }
}

/** A new session on the cable's stream, after the car's side of it changed hands. */
export async function reopenCable(car: CarRecord): Promise<void> {
  try {
    await CarLink.openUsb?.(`usb:${car.usbId}:worker`);
  } catch (error) {
    throw new LinkError(linkCode(error));
  }
}

export function sessions(car: CarRecord) {
  const signer = deviceSigner(car.keyAlias, car.keyId);
  if (car.connection === 'usb') {
    const worker = new CarSession(nativeLink, signer, `usb:${car.usbId}:worker`);
    return { worker, door: worker };
  }
  const hosts = listenerHosts(car.desk ? car.address : atCarIp(car.address, carIp));
  return { worker: new CarSession(nativeLink, signer, hosts.worker), door: new CarSession(nativeLink, signer, hosts.door) };
}

