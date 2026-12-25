// SPDX-License-Identifier: MPL-2.0
/** One selected connection per car. All operations share this lifetime and session seam. */
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { AppState, PermissionsAndroid, Platform } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { realWait } from '../protocol/actions';
import { atCarIp, listenerHosts } from '../protocol/opening';
import { CarSession, LinkError } from '../protocol/session';
import { updateActivity } from '../store/activity';
import { loadCars, type CarRecord } from '../store/cars';
import { t } from '../i18n';
import { currentConnection, setActiveRequestCar, setConnection } from './connection';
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

/** Lets go of an idle Wi-Fi hold without disturbing USB or an action in progress. */
export function releaseCarWifi(): void {
  if (running || cableCar) return;
  releaseCarNetwork();
}

/** The car whose link the Home Assistant forward keeps while it goes on in the background
 * (haBackground.ts): the idle and background releases leave it, every other one does not. */
let keptCar: string | undefined;
const keptNow = () => {
  const link = currentConnection();
  return !!keptCar && link.state === 'connected' && link.carId === keptCar;
};

/** Keeps the link held to `carId`. Without one the link goes as usual again: at once in the
 * background, where nothing may run later to let it go, after the idle time in front. */
export function keepCarLink(carId?: string): void {
  const kept = keptNow();
  keptCar = carId;
  if (keptNow()) {
    if (!running && idleTimer) { clearTimeout(idleTimer); idleTimer = undefined; }
  } else if (kept) {
    if (backgroundSince) releaseCarNetwork();
    else if (!running) releaseLater(IDLE_RELEASE_MS);
  }
}

/** Uses the car's Wi-Fi when another app (wireless phone projection) is on it, for the forward in
 * the background: it never asks Android to join one. False when it is not there, `car` goes by
 * cable or its Wi-Fi is held already. Call it in the actions' queue. */
export async function reuseCarWifi(car: CarRecord): Promise<boolean> {
  const link = currentConnection();
  if (car.desk || car.connection === 'usb' || running || !CarLink.joinShared
    || (link.state === 'connected' && link.method !== 'usb')) return false;
  CarLink.setDeskIp(null);
  const ip = await CarLink.joinShared().catch(() => null);
  if (!ip) return false;
  if (cableCar) { CarLink.closeUsb?.(); cableCar = undefined; }
  carIp = ip;
  setConnection({ state: 'connected', ssid: car.ssid, carId: car.id });
  releaseLater(releaseDelay(backgroundSince, Date.now()));
  return true;
}

/** Lets go of the car's network after `ms`, unless an action takes it first or it is kept. */
function releaseLater(ms: number): void {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = undefined;
  if (keptNow() && !releaseRequested) return;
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

async function joinCar(car: Extract<Network, { connection?: 'wifi' }>, onRetry: () => void,
  yielding: boolean): Promise<void> {
  setConnection({ state: 'joining', ssid: car.ssid, carId: car.id });
  const pause = releasedAt + REJOIN_PAUSE_MS - Date.now();
  if (pause > 0) await realWait(pause);
  joining = true;
  joiningFor = yielding ? car.id : undefined;
  if (joiningFor) for (const listener of joinListeners) listener(joiningFor);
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
          // Given way to the cable: the action goes on there, nothing failed.
          if (handover?.carId !== car.id) {
            setConnection({ state: 'none', ssid: car.ssid, carId: car.id, problem: describeError(failure) });
          }
          throw failure;
        }
        onRetry();
      }
    }
  } finally {
    joining = false;
    joiningFor = undefined;
  }
}

/** Ends a join in progress (it fails with `cancelled`) so that a pairing need not wait for it. */
export function interruptJoin(): void {
  if (!joining) return;
  CarLink.release();
  releasedAt = Date.now();
}

/** The car an action's Wi-Fi join waits for, while that join may give way to the car's cable. */
let joiningFor: string | undefined;
let handover: { carId: string; moved: Promise<Network | undefined> } | undefined;
const joinListeners = new Set<(carId: string) => void>();

/** Tells `listener` each time an action starts waiting for a car's Wi-Fi it may leave for the cable. */
export function onJoinWaiting(listener: (carId: string) => void): () => void {
  joinListeners.add(listener);
  return () => { joinListeners.delete(listener); };
}

/**
 * The car's cable came while an action waits for `carId`'s Wi-Fi: that join stops, `move` puts the
 * car on its cable (outside the queue: the waiting action sent nothing yet), and the action goes
 * on with what it gave, or joins the Wi-Fi again without it. Undefined: no such join waits now.
 */
export function giveJoinToCable(carId: string, move: () => Promise<Network | undefined>): Promise<Network | undefined> | undefined {
  if (!joining || joiningFor !== carId || handover) return undefined;
  let settle!: (moved: Network | undefined) => void;
  const moved = new Promise<Network | undefined>(resolve => { settle = resolve; });
  handover = { carId, moved };
  interruptJoin();
  void move().then(settle, () => settle(undefined));
  return moved;
}

/** Puts a car on its cable at an action's start while that cable is in (cableFollow.ts). */
let cableFirst: ((car: { id: string }) => Promise<Network | undefined>) | undefined;
export function setCableFirst(move: typeof cableFirst): void { cableFirst = move; }

/** Joins the car's Wi-Fi ahead of an action, so that actions start at once. */
export function connectCar(car: CarRecord): Promise<void> {
  if (car.desk) return Promise.resolve();
  return serialized(turn => (turn.stillWanted() ? onCarNetwork(car, async () => undefined) : Promise.resolve()))
    .catch(error => setConnection({ state: 'none', method: car.connection === 'usb' ? 'usb' : 'wifi',
      carId: car.id, problem: describeError(error) }));
}

/** The saved record when the car moved to its other connection since `car` was read (the cable
 * follow), so that queued actions go the way the car goes now. */
async function latest<N extends Network>(car: N): Promise<N> {
  const keyId = (car as { keyId?: unknown }).keyId;
  if (!car.id || typeof keyId !== 'string') return car;
  const saved = (await loadCars()).cars.find(c => c.id === car.id && c.keyId === keyId);
  return saved && (saved.connection === 'usb') !== (car.connection === 'usb') ? saved as unknown as N : car;
}

async function reach(car: Network, id: number | undefined, yielding: boolean): Promise<void> {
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
    return;
  }
  if (cableCar) { CarLink.closeUsb?.(); cableCar = undefined; }
  CarLink.setDeskIp(car.desk ?? null);
  if (car.desk) return;
  await wifiPermission();
  await joinCar(car, () => {
    if (id !== undefined) updateActivity(id, { detail: t('common.connecting') });
  }, yielding && !!car.id);
}

/**
 * Runs `run` on the car's connection, given the car as it goes now. `exact`: exactly `car`'s
 * connection, never another (a switch of connection checks the one it asks for); otherwise the
 * car's saved record decides, and a Wi-Fi join may give way to the car's cable (cableFollow.ts).
 */
export async function onCarNetwork<T, N extends Network>(car: N, run: (car: N) => Promise<T>, id?: number,
  exact = false): Promise<T> {
  await activateKeepAwakeAsync(KEEP_AWAKE);
  running++;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = undefined;
  let target = car;
  try {
    if (!exact) target = await latest(car);
    // The car's cable is in: the action goes by cable, whatever the saved choice (and the
    // choice becomes the cable). Not this car's, or no answer: its Wi-Fi as before.
    if (!exact && target.connection !== 'usb' && !target.desk && target.id && cableFirst
      && CarLink.usbAttached?.()) {
      const moved = await cableFirst({ id: target.id }).catch(() => undefined);
      if (moved) target = moved as N;
    }
    for (;;) {
      let reached = true;
      let failure: unknown;
      try { await reach(target, id, !exact); } catch (error) { reached = false; failure = error; }
      const given = handover;
      if (!given || given.carId !== target.id || target.connection === 'usb') {
        if (!reached) throw failure;
        break;
      }
      // The join gave way to the cable (or made it just then): nothing is sent before the move ends.
      handover = undefined;
      const moved = (await given.moved) as N | undefined;
      if (moved) target = moved;
      // Not this car's cable: its Wi-Fi again, unless the join made it.
      else if (reached) break;
    }
    if (id !== undefined) updateActivity(id, { detail: t('common.connected') });
    setActiveRequestCar(target.id);
    return await run(target);
  } catch (error) {
    if (target.connection === 'usb') {
      CarLink.closeUsb?.(); cableCar = undefined;
      setConnection({ state: 'none', method: 'usb', carId: target.id, problem: describeError(error) });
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

/**
 * Runs `run` over the link this app holds now for `car`, for a read behind the screens (the Home
 * Assistant forward): it never joins the car's Wi-Fi or opens its cable, and it is no action:
 * it neither holds the link nor moves its release (networkHold.ts), which may cut it short.
 * Undefined when the app holds no link to `car` now, or is in the background without keeping it
 * (keepCarLink). Call it in the actions' queue.
 */
export async function onHeldLink<T>(car: CarRecord, run: (car: CarRecord) => Promise<T>): Promise<T | undefined> {
  const link = currentConnection();
  const held = link.state === 'connected' && link.carId === car.id && !car.desk && (car.connection === 'usb'
    ? link.method === 'usb' && cableCar === car.usbId : link.method !== 'usb' && link.ssid === car.ssid);
  if (!held || (backgroundSince && keptCar !== car.id)) return undefined;
  if (car.connection !== 'usb') CarLink.setDeskIp(null);
  return run(car);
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

