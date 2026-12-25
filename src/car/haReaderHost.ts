// SPDX-License-Identifier: MPL-2.0
/** The reader key's Android side (haReader.ts): the Keystore, the car over the link held now, and
 * what the phone keeps. Undefined on iOS and on a build without it: sending then pauses while the
 * phone is locked. */
import { useSyncExternalStore } from 'react';
import { DeviceKey } from '../../modules/device-key';
import { registerReader } from '../protocol/actions';
import { HA_BRIDGE_APP } from '../protocol/haBridge';
import { CarError } from '../protocol/session';
import { keyId } from '../protocol/signing';
import type { CarRecord } from '../store/cars';
import { loadReaders, saveReaders } from '../store/haReader';
import { readHeldAsReader } from './companion';
import type { HaPoll } from './haForward';
import { createReader, type HaReader } from './haReader';
import { KeyError, readerSigner } from './nativeLink';
import { anyListener } from './operations';
import { serialized } from './queue';
import { onHeldLink } from './transport';

const listeners = new Set<() => void>();

const register = (car: CarRecord, publicKey: string) => serialized(async turn => {
  if (!turn.stillWanted()) return 'unheld' as const;
  return await onHeldLink(car, async car =>
    (await registerReader(await anyListener(car), HA_BRIDGE_APP, publicKey) ? 'done' as const : 'old' as const)) ?? 'unheld';
});

const refusal = (error: unknown) => error instanceof KeyError || (error instanceof CarError && error.status === 403);

async function read(car: CarRecord, key: string): Promise<HaPoll | 'refused'> {
  const signer = readerSigner(car.keyAlias, key);
  try {
    // The car also answers 403 to a nonce it no longer knows: a second one, with a new nonce,
    // is about the key.
    const page = await readHeldAsReader(car, HA_BRIDGE_APP, signer).catch(error => {
      if (!refusal(error)) throw error;
      return readHeldAsReader(car, HA_BRIDGE_APP, signer);
    });
    if (page === undefined) return { unheld: true };
    if (!page) return { car: 'unsupported' };
    return page.on ? { widgets: page.widgets } : { car: 'off' };
  } catch (error) {
    return refusal(error) ? 'refused' : { car: 'problem' };
  }
}

export const haReader: HaReader | undefined = DeviceKey.createReader && DeviceKey.signReader && DeviceKey.removeReader
  ? createReader({
    now: () => Date.now(),
    load: loadReaders,
    save: saveReaders,
    create: car => DeviceKey.createReader!(car.keyAlias),
    remove: id => DeviceKey.removeReader!(`car-${id}`),
    register,
    read,
    keyId,
    locked: error => error instanceof KeyError && error.code === 'ERR_KEY_LOCKED',
    onChange: () => listeners.forEach(listener => listener()),
  }) : undefined;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Sending with a locked phone needs a newer NBT Manager on `car` (READER_MANAGER). */
export const useHaReaderOld = (car?: CarRecord): boolean =>
  useSyncExternalStore(subscribe, () => !haReader || (!!car && haReader.old(car)));
