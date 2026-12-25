// SPDX-License-Identifier: MPL-2.0
/** What the phone knows of each car's reader key (car/haReader.ts), in SecureStore as the cars are:
 * the key itself stays in the Android Keystore. Stored data is checked when read. */
import * as SecureStore from 'expo-secure-store';
import { isHex } from '../protocol/bytes';
import { storeOptions } from './cars';

const ENTRY = 'ha.readers';
const MAX_CARS = 32;

export type ReaderState = {
  /** The id of the reader key this phone holds and the car took. */
  key?: string;
  /** The car may still hold a reader this phone no longer uses. */
  owed?: boolean;
  /** The car's NBT Manager, of this version ('' unknown), has no reader keys. */
  old?: string;
};
export type ReaderStates = Record<string, ReaderState>;

function checked(raw: unknown): ReaderStates {
  const states: ReaderStates = {};
  if (!raw || typeof raw !== 'object') return states;
  for (const [car, value] of Object.entries(raw).slice(0, MAX_CARS)) {
    if (!/^[0-9a-f]{16}$/.test(car) || !value || typeof value !== 'object') continue;
    const { key, owed, old } = value as { key?: unknown; owed?: unknown; old?: unknown };
    if (typeof key === 'string' && isHex(key, 32)) states[car] = { key };
    else if (owed === true) states[car] = { owed };
    else if (typeof old === 'string' && old.length <= 32) states[car] = { old };
  }
  return states;
}

/** Unreadable: nothing known, so a car's reader is made anew. */
export async function loadReaders(): Promise<ReaderStates> {
  try {
    return checked(JSON.parse(await SecureStore.getItemAsync(ENTRY) ?? 'null'));
  } catch {
    return {};
  }
}

export const saveReaders = (states: ReaderStates): Promise<void> => (Object.keys(states).length
  ? SecureStore.setItemAsync(ENTRY, JSON.stringify(states), storeOptions()) : SecureStore.deleteItemAsync(ENTRY));
