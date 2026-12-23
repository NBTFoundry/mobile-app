// SPDX-License-Identifier: MPL-2.0
/** Reaching the manager's worker: directly, through a wake request to the door, or by hand. */
import { wake, StoppedFollowing, type Cancel, type Wait } from './actions';
import type { WakeState } from './replies';
import { CarError, LinkError, type CarSession } from './session';

export const WORKER_PORT = 8080;
export const DOOR_PORT = 8081;

/** The car's worker listeners, on its two Wi-Fi networks, and an EntryNav2's on its access point;
 * pairing tries them all. */
export const CAR_WORKERS = ['172.16.222.1:8080', '172.16.224.1:8080', '172.16.222.49:8080'];

/** `address` (ip:port) at the car's address `ip` on the phone's network, when known: the
 * manager listens on both of the car's networks, at the same ports. */
export function atCarIp(address: string, ip: string): string {
  return ip ? `${ip}${address.slice(address.lastIndexOf(':'))}` : address;
}

/** Where pairing asks: the worker on the phone's network first, then the others. */
export function pairHosts(ip: string): string[] {
  const here = CAR_WORKERS.filter(host => ip && host.startsWith(`${ip}:`));
  return [...here, ...CAR_WORKERS.filter(host => !here.includes(host))];
}

export type OpeningEvent =
  | { kind: 'waking' }
  | { kind: 'opening' }
  | { kind: 'by-hand'; reason: Exclude<WakeState, 'open' | 'opening'> | 'no-door' };

/** The worker is the address the pairing reply named; the door is on the next port
 * (8080 and 8081 on the car; a desk car may use other ports). */
export function listenerHosts(address: string): { worker: string; door: string } {
  const colon = address.lastIndexOf(':');
  const port = Number(address.slice(colon + 1));
  return { worker: address, door: `${address.slice(0, colon)}:${port + 1}` };
}

async function answers(session: CarSession): Promise<boolean> {
  try {
    await session.probe();
    return true;
  } catch (error) {
    if (error instanceof LinkError) return false;
    throw error;
  }
}

async function pollWorker(worker: CarSession, cancel: Cancel, wait: Wait, everyMs: number, forMs: number) {
  const started = Date.now();
  while (Date.now() - started < forMs) {
    if (cancel.cancelled) throw new StoppedFollowing();
    await wait(everyMs);
    if (await answers(worker)) return true;
  }
  return false;
}

/** How long the car may take to open App Manager: its plugin gives up after 20 s. */
const OPENING_MS = 25_000;

/**
 * Follows a wake: the door answers the same request's outcome for 30 s, `opening`
 * until App Manager is on the car's screen (then `open`), or why it did not open.
 * Managers before 0.15.0 answer `off` at the second ask.
 */
async function followWake(door: CarSession, cancel: Cancel, wait: Wait): Promise<Exclude<WakeState, 'opening'>> {
  const started = Date.now();
  while (Date.now() - started < OPENING_MS) {
    if (cancel.cancelled) throw new StoppedFollowing();
    await wait(1000);
    try {
      const state = await wake(door);
      if (state !== 'opening') return state;
    } catch (error) {
      if (!(error instanceof LinkError)) throw error;
    }
  }
  return 'busy';
}

/**
 * Returns a session with the worker once App Manager is open on the car.
 * The plugin opens it only when the car allows; otherwise the driver opens it, within
 * `byHandMs` (0: not waited for).
 */
export async function reachManager(worker: CarSession, door: CarSession, onEvent: (e: OpeningEvent) => void,
  cancel: Cancel, wait: Wait, byHandMs = 5 * 60_000): Promise<CarSession> {
  if (await answers(worker)) return worker;
  onEvent({ kind: 'waking' });
  let state: WakeState | 'no-door';
  try {
    state = await wake(door);
  } catch (error) {
    if (!(error instanceof LinkError)) throw error;
    state = 'no-door';
  }
  if (state === 'opening') {
    onEvent({ kind: 'opening' });
    state = await followWake(door, cancel, wait);
  } else if (state === 'open') {
    onEvent({ kind: 'opening' });
  }
  if (state === 'open') {
    if (await pollWorker(worker, cancel, wait, 1000, 20_000)) return worker;
    state = 'busy';
  }
  onEvent({ kind: 'by-hand', reason: state });
  if (byHandMs > 0 && await pollWorker(worker, cancel, wait, 2000, byHandMs)) return worker;
  throw new LinkError('manager-closed');
}

/** Who has the cable: App Manager's worker refuses a wake (404); the car's door, there while App
 * Manager is closed (NBT Manager 0.37.0), answers it; `old`: this build cannot ask over USB. */
async function askCable(session: CarSession): Promise<WakeState | 'worker' | 'old'> {
  try {
    return await wake(session);
  } catch (error) {
    if (error instanceof CarError && error.status === 404) return 'worker';
    if (error instanceof LinkError && error.code === 'not-allowed') return 'old';
    throw error;
  }
}

/**
 * reachManager() over the cable, where the worker and the door answer on the same stream, one
 * at a time: the door opens App Manager, then hands the cable to its worker. `reopen` starts a
 * session again on the stream after that hand-over.
 */
export async function reachManagerUsb(session: CarSession, reopen: () => Promise<unknown>,
  onEvent: (e: OpeningEvent) => void, cancel: Cancel, wait: Wait, byHandMs = 5 * 60_000): Promise<CarSession> {
  const first = await askCable(session);
  if (first === 'old') await session.probe();
  if (first === 'worker' || first === 'old') return session;
  /** Asked again: `undefined` while the cable changes hands. */
  const again = async (everyMs: number) => {
    if (cancel.cancelled) throw new StoppedFollowing();
    await wait(everyMs);
    try {
      await reopen();
      await session.probe(); // a new session on the stream: a new nonce
      const state = await askCable(session);
      return state === 'old' ? undefined : state;
    } catch (error) {
      if (error instanceof LinkError) return undefined;
      throw error;
    }
  };
  onEvent({ kind: 'waking' });
  let state: Exclude<WakeState, 'open' | 'opening'> | 'no-door' = 'busy';
  if (first === 'open' || first === 'opening') {
    onEvent({ kind: 'opening' });
    const started = Date.now();
    while (Date.now() - started < OPENING_MS + 20_000) {
      const now = await again(1000);
      if (now === 'worker') return session;
      if (now && now !== 'open' && now !== 'opening') { state = now; break; }
    }
  } else {
    state = first;
  }
  onEvent({ kind: 'by-hand', reason: state });
  const started = Date.now();
  while (Date.now() - started < byHandMs) {
    if (await again(2000) === 'worker') return session;
  }
  throw new LinkError('manager-closed');
}
