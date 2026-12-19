// SPDX-License-Identifier: MPL-2.0
/**
 * HA Bridge's values to Home Assistant, decided here without React Native (car/homeAssistant.ts
 * gives it the phone's state). While it is on with an address and a token, the app in front and
 * linked to a car with HA Bridge, the car's page is read every 5 s; a value goes to Home
 * Assistant when it changed, and again every 5 minutes, one request at a time per entity. The
 * car gives no values (HA Bridge not running, no page): read again after 30 s. Home Assistant
 * fails: nothing is read or sent for a minute. Off: nothing is read or sent. Send now reads the
 * car at once and sends every value, the minute's wait cut short.
 */
import type { Widget } from '../protocol/companion';
import { readHaRows, type HaRow } from '../protocol/haBridge';
import { HaError, haStates, stateRequest, type HaErrorCode, type HaRequest } from '../protocol/homeAssistant';
import type { CarRecord } from '../store/cars';

export const HA_POLL_MS = 5000;
export const HA_IDLE_MS = 30_000;
export const HA_REFRESH_MS = 5 * 60_000;
export const HA_PAUSE_MS = 60_000;

/** Why the car gave no values: HA Bridge is not running, there is no page, it did not answer. */
export type HaCarState = 'off' | 'unsupported' | 'problem';
/** The car's page read once: its widgets, why there are none, or no link held to read it. */
export type HaPoll = { widgets: readonly Widget[] } | { car: HaCarState } | { unheld: true };

/** What decides the forward: the setting, the token, the car linked now (`linked`) when it has
 * HA Bridge (`car`), the app in front (`active`). */
export type HaInputs = { on: boolean; url?: string; token?: string; linked: boolean; car?: CarRecord; active: boolean };

export type HaForwardStatus = {
  /** Why no car is read: `off` (or no address or token), `link` (no link to a car), `app` (the
   * car linked has no HA Bridge). */
  waiting?: 'off' | 'link' | 'app';
  car?: HaCarState;
  /** Values Home Assistant took since the app started, the last one when. */
  sent: number;
  lastSentAt?: number;
  /** The last failure, until a value goes through; sending waits HA_PAUSE_MS after it. */
  error?: HaErrorCode;
  errorStatus?: number;
  /** The last failure and when, kept once values go through again (not for another address or
   * token). */
  lastError?: { code: HaErrorCode; status?: number; at: number };
};

export type HaForwardDeps = {
  poll: (car: CarRecord) => Promise<HaPoll>;
  send: (request: HaRequest) => Promise<unknown>;
  now: () => number;
  onStatus: (status: HaForwardStatus) => void;
};

const waitingFor = (i: HaInputs): HaForwardStatus['waiting'] =>
  (!i.on || !i.url || !i.token ? 'off' : !i.linked ? 'link' : !i.car ? 'app' : undefined);

export function createForwarder(deps: HaForwardDeps) {
  let inputs: HaInputs = { on: false, linked: false, active: false };
  let status: HaForwardStatus = { waiting: 'off', sent: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Each start of reading: what an earlier one reads late is dropped. */
  let run = 0;
  /** Each address or token: answers for an earlier one are dropped. */
  let server = 0;
  let pausedUntil = 0;
  /** Per entity, what it was last sent with and when. */
  const last = new Map<string, { key: string; at: number }>();
  const sending = new Set<string>();

  function publish(change: Partial<HaForwardStatus>): void {
    const next = { ...status, ...change };
    if ((Object.keys(next) as (keyof HaForwardStatus)[]).every(k => next[k] === status[k])) return;
    status = next;
    deps.onStatus(status);
  }

  const reading = () => !waitingFor(inputs) && inputs.active;

  function stop(): void {
    run++;
    if (timer) clearTimeout(timer);
    timer = undefined;
  }

  function later(ms: number, mine: number): void {
    timer = setTimeout(() => { timer = undefined; void tick(mine); }, ms);
  }

  async function tick(mine: number): Promise<void> {
    if (mine !== run || !reading()) return;
    const paused = pausedUntil - deps.now();
    if (paused > 0) { later(paused, mine); return; }
    const car = inputs.car!;
    const result = await deps.poll(car);
    if (mine !== run || !reading()) return;
    if ('widgets' in result) {
      publish({ car: undefined });
      const answers = forward(car.name, readHaRows(result.widgets));
      later(HA_POLL_MS, mine);
      await answers;
      return;
    }
    if ('car' in result) publish({ car: result.car });
    later(HA_IDLE_MS, mine);
  }

  /** Sends what changed; settles when Home Assistant answered them all. */
  function forward(carName: string, rows: readonly HaRow[]): Promise<unknown> {
    const { url, token } = inputs;
    if (!url || !token) return Promise.resolve();
    const mine = server;
    const answers: Promise<unknown>[] = [];
    for (const state of haStates(carName, rows)) {
      const id = state.entityId;
      const key = JSON.stringify([state.state, state.attributes]);
      const before = last.get(id);
      if (sending.has(id) || (before?.key === key && deps.now() - before.at < HA_REFRESH_MS)) continue;
      sending.add(id);
      answers.push(deps.send(stateRequest(url, token, state)).then(() => {
        if (mine !== server) return;
        last.set(id, { key, at: deps.now() });
        publish({ sent: status.sent + 1, lastSentAt: deps.now(), error: undefined, errorStatus: undefined });
      }, (error: unknown) => {
        if (mine !== server) return;
        pausedUntil = deps.now() + HA_PAUSE_MS;
        const code = error instanceof HaError ? error.code : 'network';
        const errorStatus = error instanceof HaError ? error.status : undefined;
        publish({ error: code, errorStatus, lastError: { code, status: errorStatus, at: deps.now() } });
      }).finally(() => sending.delete(id)));
    }
    return Promise.all(answers);
  }

  /** Takes the phone's state now: starts reading, stops, or goes on. */
  function update(next: HaInputs): void {
    const was = reading();
    const before = inputs;
    inputs = next;
    if (next.url !== before.url || next.token !== before.token) {
      server++;
      last.clear();
      pausedUntil = 0;
      publish({ error: undefined, errorStatus: undefined, lastError: undefined });
    }
    // Turned on again: every value goes again.
    if (!next.on) last.clear();
    const waiting = waitingFor(next);
    publish(waiting ? { waiting, car: undefined } : { waiting });
    const now = reading();
    if (now && (!was || next.car?.id !== before.car?.id)) {
      stop();
      void tick(run);
    } else if (!now && was) {
      stop();
    }
  }

  /** Reads the car now and sends every value, even unchanged, without the wait after a failure;
   * settles when Home Assistant answered (at once when nothing may be read). */
  async function sendNow(): Promise<void> {
    if (!reading()) return;
    last.clear();
    pausedUntil = 0;
    publish({ error: undefined, errorStatus: undefined });
    stop();
    await tick(run);
  }

  return { update, sendNow, status: () => status };
}
