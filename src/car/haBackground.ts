// SPDX-License-Identifier: MPL-2.0
/**
 * Whether the Home Assistant forward goes on while the app is not in front (Android), decided here
 * without React Native: haBackgroundHost.ts gives it Android's service, homeAssistant.ts the
 * phone's state. It starts with the app in front only, once the linked car gave values, and keeps
 * that car's link. It ends when the setting is turned off, on Stop, when the car is forgotten or
 * another is linked, and after HA_GONE_MS without values. Meanwhile it only looks for the car on
 * a network another app joined: it never joins one, which could show Android's dialog over what
 * the driver looks at. After Stop it starts again with the next link to the car, not before.
 */
import type { CarRecord } from '../store/cars';
import type { HaForwardStatus } from './haForward';

/** Without values for this long, the car is gone. */
export const HA_GONE_MS = 10 * 60_000;
/** How often a car that gives none is looked for. */
export const HA_LOOK_MS = 30_000;

export type BackgroundHost = {
  /** Starts the service with its notification; false when Android does not let it. */
  start: (text: string) => boolean;
  show: (text: string) => void;
  end: () => void;
  /** Keeps the link held to this car; without one, lets go as usual. */
  keep: (carId?: string) => void;
  /** Uses the car's network when another app is on it. */
  reuse: (car: CarRecord) => Promise<unknown>;
  /** The notification's line. */
  notice: (status: HaForwardStatus, carName: string) => string;
};

export type BackgroundInputs = {
  /** Sending and going on in the background are both on, with an address and a token. */
  wanted: boolean;
  /** The app is on screen. */
  front: boolean;
  cars: readonly CarRecord[];
  /** The car linked now, and whether it has HA Bridge. */
  linked?: { id: string; bridge: boolean };
  status: HaForwardStatus;
};

export function createBackground(deps: { now: () => number; onEnd: () => void }) {
  let host: BackgroundHost | undefined;
  let carId: string | undefined;
  let inputs: BackgroundInputs = { wanted: false, front: false, cars: [], status: { sent: 0 } };
  let shown = '';
  let seenAt = 0;
  /** The car linked now gave values since it was linked or the last end. */
  let fresh = false;
  /** Stop was tapped, until the car is linked anew. */
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const carOf = (id: string | undefined) => inputs.cars.find(c => c.id === id);

  function end(): void {
    if (!carId) return;
    carId = undefined;
    fresh = false;
    if (timer) clearInterval(timer);
    timer = undefined;
    host!.keep(undefined);
    host!.end();
    deps.onEnd();
  }

  function look(): void {
    const car = carOf(carId);
    if (!car || deps.now() - seenAt >= HA_GONE_MS) { end(); return; }
    if (deps.now() - seenAt >= HA_LOOK_MS) void host!.reuse(car).catch(() => undefined);
  }

  function follow(car: CarRecord): void {
    carId = car.id;
    seenAt = deps.now();
    host!.keep(car.id);
  }

  function update(next: BackgroundInputs): void {
    const before = inputs.linked?.id;
    inputs = next;
    const { linked } = next;
    if (linked?.id !== before) fresh = false;
    if (!linked) stopped = false;
    const now = linked?.bridge ? carOf(linked.id) : undefined;
    if (carId) {
      if (!next.wanted || !carOf(carId) || (linked && !now)) { end(); return; }
      if (now && now.id !== carId) {
        if (!next.front) { end(); return; }
        follow(now);
      }
      const text = host!.notice(next.status, carOf(carId)!.name);
      if (text !== shown) host!.show(text);
      shown = text;
      return;
    }
    if (!host || !next.wanted || !next.front || !now || !fresh || stopped) return;
    const text = host.notice(next.status, now.name);
    if (!host.start(text)) return;
    shown = text;
    follow(now);
    timer = setInterval(look, HA_LOOK_MS);
  }

  return {
    /** Android's side; without one nothing goes on in the background. */
    setHost(next: BackgroundHost): void { host = next; },
    update,
    /** The linked car answered: with values, or while the locked phone could not ask for them. */
    answered(values: boolean): void {
      seenAt = deps.now();
      if (values) fresh = true;
    },
    /** Stop on the notification, or Android ended the service. */
    stop(): void {
      if (!carId) return;
      stopped = true;
      end();
    },
    running: (): boolean => !!carId,
  };
}
