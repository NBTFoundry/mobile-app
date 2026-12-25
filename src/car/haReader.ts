// SPDX-License-Identifier: MPL-2.0
/**
 * The reader key of the Home Assistant forward in the background (Android), decided here without
 * React Native; haReaderHost.ts gives it the Keystore and the car. The key that pairs the phone
 * signs only while the phone is unlocked. So that sending goes on while it is locked, the phone
 * makes a second key per car, which the car takes for reading HA Bridge's page and nothing else
 * (PROTOCOL.md, "Reader keys"); native code signs nothing else with it either.
 *
 * It exists only while the user has sending go on in the background: made once a read signed with
 * the pairing key gave values and the service runs, deleted on the phone when that switch or
 * sending is turned off or the car is forgotten, and then on the car over the next link an action
 * makes. A car that refuses it gets a new one after the next unlocked read; an NBT Manager without
 * reader keys is asked again once its version changed.
 */
import type { CarRecord } from '../store/cars';
import type { ReaderState, ReaderStates } from '../store/haReader';
import type { HaPoll } from './haForward';

/** The first NBT Manager with reader keys. */
export const READER_MANAGER = '0.58.0';
/** Between two tries when the car could not take or remove a reader. */
export const READER_RETRY_MS = 5 * 60_000;

export type ReaderDeps = {
  now: () => number;
  load: () => Promise<ReaderStates>;
  save: (states: ReaderStates) => Promise<void>;
  /** Makes the car's reader key, in place of one it had: its public key. */
  create: (car: CarRecord) => Promise<string>;
  /** Deletes the phone's reader key of a car. */
  remove: (carId: string) => Promise<void>;
  /** Gives the car the public key, or none ('') to remove the reader, signed with the pairing key
   * over the link held now. `unheld`: no such link. */
  register: (car: CarRecord, publicKey: string) => Promise<'done' | 'old' | 'unheld'>;
  /** Reads HA Bridge's page with the reader key. */
  read: (car: CarRecord, keyId: string) => Promise<HaPoll | 'refused'>;
  keyId: (publicKey: string) => string;
  /** The phone is locked: the pairing key does not sign. */
  locked: (error: unknown) => boolean;
  onChange: () => void;
};

export type ReaderInputs = {
  /** Sending and going on in the background are both on, with an address and a token. */
  wanted: boolean;
  cars: readonly CarRecord[];
  /** The car linked now. */
  linked?: CarRecord;
};

const versionOf = (car: CarRecord) => car.manager?.version ?? '';

/** Whether `version` (x.y.z) comes before `than`; false for any other text. */
function before(version: string, than: string): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
  if (!parts) return false;
  const other = than.split('.').map(Number);
  const i = parts.findIndex((part, n) => part !== other[n]);
  return i >= 0 && parts[i]! < other[i]!;
}

export function createReader(deps: ReaderDeps) {
  let inputs: ReaderInputs = { wanted: false, cars: [] };
  let states: ReaderStates | undefined;
  let retryAt = 0;
  /** One change at a time. */
  let work: Promise<unknown> = Promise.resolve();
  let settling = false;

  const carOf = (id: string) => inputs.cars.find(c => c.id === id);
  async function known(): Promise<ReaderStates> {
    if (!states) {
      const loaded = await deps.load();
      states ??= loaded;
      deps.onChange();
    }
    return states;
  }

  /** Kept in memory even when storage fails: then a restart makes the reader anew. */
  async function put(id: string, state?: ReaderState): Promise<void> {
    const next = { ...await known() };
    if (state) next[id] = state;
    else delete next[id];
    states = next;
    await deps.save(next).catch(() => undefined);
    deps.onChange();
  }

  function queued(run: () => Promise<void>): Promise<void> {
    const next = work.then(run).catch(() => undefined);
    work = next;
    return next;
  }

  /** Deletes the phone's key; the car's part is owed. */
  async function drop(id: string): Promise<void> {
    await deps.remove(id).catch(() => undefined);
    await put(id, { owed: true });
  }

  /** Not wanted, or its car forgotten: nothing of it stays. */
  async function clean(): Promise<void> {
    for (const [id, state] of Object.entries(await known())) {
      if (!carOf(id)) {
        // Its pairing key is gone too, so the car cannot be asked; without this key what it
        // still holds opens nothing.
        await deps.remove(id).catch(() => undefined);
        await put(id);
      } else if (!inputs.wanted && state.key) await drop(id);
      else if (!inputs.wanted && !state.owed) await put(id);
    }
    const car = inputs.linked;
    if (inputs.wanted || !car || !states?.[car.id]?.owed || deps.now() < retryAt) return;
    try {
      if (await deps.register(car, '') !== 'unheld') await put(car.id);
    } catch {
      retryAt = deps.now() + READER_RETRY_MS;
    }
  }

  async function make(car: CarRecord): Promise<void> {
    const state = (await known())[car.id];
    if (!inputs.wanted || !carOf(car.id) || state?.key || state?.old === versionOf(car) || deps.now() < retryAt) return;
    try {
      const publicKey = await deps.create(car);
      // Before the car has it, so that a restart in between still removes it there.
      await put(car.id, { owed: true });
      const answer = await deps.register(car, publicKey);
      if (answer === 'done') { await put(car.id, { key: deps.keyId(publicKey) }); return; }
      await deps.remove(car.id).catch(() => undefined);
      if (answer === 'old') await put(car.id, { old: versionOf(car) });
    } catch (error) {
      await deps.remove(car.id).catch(() => undefined);
      // Locked just now: the next read that gives values comes from an unlocked phone.
      if (!deps.locked(error)) retryAt = deps.now() + READER_RETRY_MS;
    }
  }

  function settle(): void {
    if (settling) return;
    settling = true;
    void queued(async () => { settling = false; await clean(); });
  }

  return {
    /** The phone's state now. */
    update(next: ReaderInputs): void {
      inputs = next;
      settle();
    },
    /** A read signed with the pairing key gave values and the forward goes on in the background. */
    ensure(car: CarRecord): void {
      if (states?.[car.id]?.key) return;
      void queued(() => make(car));
    },
    /** Reads the page while the phone is locked; undefined without a reader the car takes. */
    async read(car: CarRecord): Promise<HaPoll | undefined> {
      const key = (await known())[car.id]?.key;
      if (!key || !inputs.wanted) return undefined;
      const result = await deps.read(car, key);
      if (result !== 'refused') return result;
      await queued(async () => { if (states?.[car.id]?.key === key) await drop(car.id); });
      return undefined;
    },
    /** The car's NBT Manager is known to have no reader keys. */
    old(car: CarRecord): boolean {
      const state = states?.[car.id];
      if (state?.key) return false;
      return state?.old === versionOf(car) || car.manager === null || before(versionOf(car), READER_MANAGER);
    },
  };
}

export type HaReader = ReturnType<typeof createReader>;
