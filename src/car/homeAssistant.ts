// SPDX-License-Identifier: MPL-2.0
/**
 * The forward of HA Bridge's values to Home Assistant (haForward.ts), given the phone's state:
 * the setting, the car the app is linked to now and whether the app is in front. It never
 * makes a link: it reads over the one an action made (companion.ts `readHeldCompanion`), which
 * is let go as usual, 5 minutes after the last action or 2 after the app left the front. The
 * values go from the phone to the user's own server, never to the car or to NBTFoundry.
 */
import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import { HA_BRIDGE_APP } from '../protocol/haBridge';
import { HaError, callHa, checkHaToken, checkHaUrl, testHa } from '../protocol/homeAssistant';
import type { CarRecord } from '../store/cars';
import { haToken, homeAssistant, loadHomeAssistant, subscribeHomeAssistant } from '../store/homeAssistant';
import { readHeldCompanion } from './companion';
import { currentConnection, subscribeConnection } from './connection';
import { createForwarder, type HaForwardStatus, type HaPoll } from './haForward';

let shown: HaForwardStatus = { waiting: 'off', sent: 0 };
const listeners = new Set<() => void>();

async function poll(car: CarRecord): Promise<HaPoll> {
  const result = await readHeldCompanion(car, HA_BRIDGE_APP);
  if ('unheld' in result) return result;
  if ('problem' in result) return { car: 'problem' };
  if ('unsupported' in result) return { car: 'unsupported' };
  return result.page.on ? { widgets: result.page.widgets } : { car: 'off' };
}

const forwarder = createForwarder({
  poll,
  send: request => callHa(request),
  read: request => callHa(request, true),
  now: () => Date.now(),
  onStatus: status => {
    shown = status;
    listeners.forEach(listener => listener());
  },
});

let cars: readonly CarRecord[] = [];
let following = false;

function evaluate(): void {
  const settings = homeAssistant();
  const link = currentConnection();
  const linked = following && link.state === 'connected' ? cars.find(c => c.id === link.carId) : undefined;
  forwarder.update({ on: following && settings.on, url: settings.url, token: haToken(), linked: !!linked,
    car: linked?.apps?.some(a => a.id === HA_BRIDGE_APP) ? linked : undefined, active: AppState.currentState === 'active' });
}

/** The paired cars as the app has them now (their names, connections and applications). */
export function setHaCars(next: readonly CarRecord[]): void {
  cars = next;
  evaluate();
}

/** Follows the setting, the link and the app's state until the returned function is called. */
export function followHomeAssistant(): () => void {
  following = true;
  const offSetting = subscribeHomeAssistant(evaluate);
  const offLink = subscribeConnection(evaluate);
  const app = AppState.addEventListener('change', evaluate);
  void loadHomeAssistant().then(evaluate);
  evaluate();
  return () => {
    following = false;
    offSetting();
    offLink();
    app.remove();
    evaluate();
  };
}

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
