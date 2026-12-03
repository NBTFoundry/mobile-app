// SPDX-License-Identifier: MPL-2.0
/** Google Play In-App Updates (Android): what Google Play would install on this phone now, and its
 * update screen. Absent from iOS and from store builds before it: then nothing is asked. */
import { requireOptionalNativeModule } from 'expo-modules-core';

/** `available`: Play would install `build` now; `started`: an update this app started still runs;
 * `none`: nothing newer for this phone. */
export type PlayAnswer = { state: 'available' | 'started' | 'none'; build: number };

export type PlayStart = 'started' | 'cancelled' | 'unavailable' | 'failed';

type PlayUpdateNative = {
  check(): Promise<unknown>;
  start(): Promise<unknown>;
};

const native = requireOptionalNativeModule<PlayUpdateNative>('PlayUpdate');

/** Parses the module's answer; undefined when Play could not answer or it is malformed. */
export function parsePlayAnswer(value: unknown): PlayAnswer | undefined {
  const { state, build } = (value ?? {}) as { state?: unknown; build?: unknown };
  if (state === 'none') return { state, build: 0 };
  if ((state === 'available' || state === 'started') && typeof build === 'number' && Number.isInteger(build)
    && build > 0 && build < 2 ** 31) return { state, build };
  return undefined;
}

/** What Google Play would install on this phone now; undefined when it cannot be asked. */
export async function checkPlayUpdate(): Promise<PlayAnswer | undefined> {
  if (!native) return undefined;
  try {
    return parsePlayAnswer(await native.check());
  } catch {
    return undefined;
  }
}

/** Opens Play's update screen; `unavailable` when there is nothing it would install this way. */
export async function startPlayUpdate(): Promise<PlayStart> {
  if (!native) return 'unavailable';
  try {
    const result = await native.start();
    return result === 'started' || result === 'cancelled' || result === 'unavailable' ? result : 'failed';
  } catch {
    return 'failed';
  }
}
