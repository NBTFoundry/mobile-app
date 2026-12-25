// SPDX-License-Identifier: MPL-2.0
/**
 * The forward of HA Bridge's values to Home Assistant (haForward.ts), given the phone's state:
 * the setting, the car the app is linked to now and whether the app is in front. It never
 * makes a link: it reads over the one an action made (companion.ts `readHeldCompanion`), which
 * is let go as usual, 5 minutes after the last action or 2 after the app left the front, unless
 * the user has it go on in the background (haBackground.ts, Android), which keeps it. The
 * values go from the phone to the user's own server, never to the car or to NBTFoundry.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { HA_BRIDGE_APP } from '../protocol/haBridge';
import { HaError, callHa, checkHaToken, checkHaUrl, testHa } from '../protocol/homeAssistant';
import type { CarRecord } from '../store/cars';
import { haToken, homeAssistant, loadHomeAssistant, subscribeHomeAssistant } from '../store/homeAssistant';
import { readHeldCompanion } from './companion';
import { createBackground, type BackgroundHost } from './haBackground';
import { currentConnection, subscribeConnection } from './connection';
import type { HaReader } from './haReader';
import { createForwarder, type HaForwardStatus, type HaPoll } from './haForward';

let shown: HaForwardStatus = { waiting: 'off', sent: 0 };
const listeners = new Set<() => void>();

/** The key that reads the page while the phone is locked (haReaderHost.ts, Android). */
let reader: HaReader | undefined;

async function poll(car: CarRecord): Promise<HaPoll> {
  const result = await readHeldCompanion(car, HA_BRIDGE_APP);
  if ('unheld' in result) return result;
  if ('problem' in result) {
    if (!('locked' in result)) return { car: 'problem' };
    const read = await reader?.read(car);
    // Without a reader key the car answered, but the locked phone could not ask it for values.
    if (!read || 'widgets' in read) background.answered(!!read);
    return read ?? { car: 'locked' };
  }
  if ('unsupported' in result) return { car: 'unsupported' };
  if (!result.page.on) return { car: 'off' };
  background.answered(true);
  followBackground();
  if (background.running()) reader?.ensure(car);
  return { widgets: result.page.widgets };
}

const background = createBackground({ now: () => Date.now(), onEnd: () => {
  if (leaving) leave();
  else evaluate();
} });

const forwarder = createForwarder({
  poll,
  send: request => callHa(request),
  read: request => callHa(request, true),
  now: () => Date.now(),
  onStatus: status => {
    shown = status;
    listeners.forEach(listener => listener());
    followBackground();
  },
});

let cars: readonly CarRecord[] = [];
/** The phone's cars and setting are read: before, nothing is known to be off or forgotten. */
let carsKnown = false;
let following = false;
/** Undoes followHomeAssistant. */
let unfollow = () => {};
/** The screens are gone (the app was swiped away) while the forward goes on without them. */
let leaving = false;

function linkedCar(): CarRecord | undefined {
  const link = currentConnection();
  return following && link.state === 'connected' ? cars.find(c => c.id === link.carId) : undefined;
}

const hasBridge = (car: CarRecord) => !!car.apps?.some(a => a.id === HA_BRIDGE_APP);
const inFront = () => AppState.currentState === 'active';

/** Sending and going on in the background are both on and set up. */
function wantsBackground(): boolean {
  const settings = homeAssistant();
  return settings.on && !!settings.background && !!settings.url && !!haToken();
}

function followBackground(): void {
  const linked = linkedCar();
  background.update({ cars, status: shown, front: inFront(),
    wanted: following && wantsBackground(),
    linked: linked && { id: linked.id, bridge: hasBridge(linked) } });
}

function evaluate(): void {
  followBackground();
  const settings = homeAssistant();
  const linked = linkedCar();
  if (carsKnown && settings.ready) reader?.update({ wanted: wantsBackground(), cars, linked });
  forwarder.update({ on: following && settings.on, url: settings.url, token: haToken(), linked: !!linked,
    car: linked && hasBridge(linked) ? linked : undefined, active: inFront() || background.running() });
}

/** The paired cars as the app has them now (their names, connections and applications). */
export function setHaCars(next: readonly CarRecord[]): void {
  cars = next;
  carsKnown = true;
  evaluate();
}

function leave(): void {
  leaving = false;
  following = false;
  unfollow();
  evaluate();
}

/** Follows the setting, the link and the app's state until the returned function is called, and
 * from then on for as long as the forward goes on in the background. */
export function followHomeAssistant(): () => void {
  const stop = () => {
    if (background.running()) leaving = true;
    else leave();
  };
  if (following) {
    // The screens are back while it went on without them.
    leaving = false;
    evaluate();
    return stop;
  }
  following = true;
  const offSetting = subscribeHomeAssistant(evaluate);
  const offLink = subscribeConnection(evaluate);
  const app = AppState.addEventListener('change', evaluate);
  unfollow = () => {
    offSetting();
    offLink();
    app.remove();
  };
  void loadHomeAssistant().then(evaluate);
  evaluate();
  return stop;
}

/** What lets the forward go on in the background (haBackgroundHost.ts). */
export const setHaBackgroundHost = (host: BackgroundHost): void => background.setHost(host);

/** What reads the page while the phone is locked (haReaderHost.ts). */
export const setHaReader = (next?: HaReader): void => { reader = next; };

/** Stop on the forward's notification. */
export const stopHaBackground = (): void => background.stop();

/** Reads the linked car now and sends every value (Send now); settles when Home Assistant answered. */
export const sendHaNow = (): Promise<void> => forwarder.sendNow();

export const haForwardStatus = (): HaForwardStatus => shown;

export function useHaForwardStatus(): HaForwardStatus {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, haForwardStatus);
}

/** Asks Home Assistant at `url` whether it takes `token` (the saved one when none is typed);
 * throws HaError (`bad-token` without either). */
export async function testHomeAssistant(url: string, token?: string): Promise<void> {
  const address = checkHaUrl(url);
  const key = token ? checkHaToken(token) : haToken();
  if (!key) throw new HaError('bad-token');
  await testHa(address, key);
}
