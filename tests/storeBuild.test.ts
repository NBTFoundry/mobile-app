// SPDX-License-Identifier: MPL-2.0
/** The Google Play bar: offered on another build than the catalog's newest, until dismissed. */
import { checkPlayUpdate, parsePlayAnswer, startPlayUpdate } from '../modules/play-update';
import { parsePhone, parsePhoneNext } from '../src/store/catalog';
import { newestStoreBuild, STORE_HOLD_MS, storeBuildToOffer, storeOffer } from '../src/store/storeBuild';

jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));
jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }));

const phone = { version: '0.4.0', build: 1014, runtime: '0.4.0-f0f4e761e3e6' };

it('reads the newest Play build from the catalog, and leaves a malformed one out', () => {
  expect(parsePhone(phone)).toEqual(phone);
  for (const bad of [undefined, null, 'x', { ...phone, build: '1014' }, { ...phone, build: 0 }, { ...phone, build: 1.5 },
    { ...phone, runtime: '0.3.0-f0f4e761e3e6' }, { ...phone, runtime: '0.4.0-F0F4E761E3E6' }, { ...phone, version: '0.4' }]) {
    expect(parsePhone(bad)).toBeUndefined();
  }
});

it('offers a build on another runtime, not an older version, until it is dismissed', () => {
  // Build 1013 (another runtime of 0.4.0), and 0.3.0: offered.
  expect(storeBuildToOffer(phone, '0.4.0-6bd4c6d01a0e', undefined, 'android')).toEqual(phone);
  expect(storeBuildToOffer(phone, '0.3.0-0123456789ab', undefined, 'android')).toEqual(phone);
  // This build, a newer version than the catalog knows, a debug or kit build: nothing.
  expect(storeBuildToOffer(phone, phone.runtime, undefined, 'android')).toBeUndefined();
  expect(storeBuildToOffer(phone, '0.5.0-0123456789ab', undefined, 'android')).toBeUndefined();
  expect(storeBuildToOffer(phone, undefined, undefined, 'android')).toBeUndefined();
  expect(storeBuildToOffer(undefined, '0.3.0-0123456789ab', undefined, 'android')).toBeUndefined();
  // Dismissed: hidden until a newer build.
  expect(storeBuildToOffer(phone, '0.3.0-0123456789ab', 1014, 'android')).toBeUndefined();
  expect(storeBuildToOffer({ ...phone, build: 1015 }, '0.3.0-0123456789ab', 1014, 'android')).toMatchObject({ build: 1015 });
});

it('offers no Google Play build on iOS, whose runtime never matches it', () => {
  expect(storeBuildToOffer(phone, '0.3.0-0123456789ab', undefined, 'ios')).toBeUndefined();
});

it('offers a build the catalog holds back once its hold has passed', () => {
  const next = { version: '0.5.0', build: 1015, runtime: '0.5.0-e0ba4cead921' };
  const waiting = parsePhoneNext({ ...next, seen: '2026-12-02T14:17:38Z' })!;
  expect(waiting).toEqual({ ...next, seen: Date.UTC(2026, 11, 2, 14, 17, 38) });
  for (const bad of [{ ...next }, { ...next, seen: 'soon' }, { ...next, seen: 1 }, { ...next, build: 0, seen: '2026-12-02T14:17:38Z' }]) {
    expect(parsePhoneNext(bad)).toBeUndefined();
  }
  // Held: the published build; once the hold has passed: the waiting one, never an older one.
  expect(newestStoreBuild(phone, waiting, waiting.seen + STORE_HOLD_MS - 1)).toEqual(phone);
  expect(newestStoreBuild(phone, waiting, waiting.seen + STORE_HOLD_MS)).toEqual(next);
  expect(newestStoreBuild(undefined, waiting, waiting.seen + STORE_HOLD_MS)).toEqual(next);
  expect(newestStoreBuild({ ...next, build: 1016 }, waiting, waiting.seen + STORE_HOLD_MS)).toMatchObject({ build: 1016 });
  expect(newestStoreBuild(phone, undefined, Date.now())).toEqual(phone);
});

it('reads what Google Play would install, and leaves anything else out', async () => {
  expect(parsePlayAnswer({ state: 'available', build: 1019 })).toEqual({ state: 'available', build: 1019 });
  expect(parsePlayAnswer({ state: 'started', build: 1019 })).toEqual({ state: 'started', build: 1019 });
  expect(parsePlayAnswer({ state: 'none', build: 0 })).toEqual({ state: 'none', build: 0 });
  for (const bad of [undefined, null, 'x', { state: 'unknown', build: 0 }, { state: 'available', build: 0 },
    { state: 'available', build: '1019' }, { state: 'available', build: 1.5 }, { state: 'available', build: 2 ** 31 }]) {
    expect(parsePlayAnswer(bad)).toBeUndefined();
  }
  // A build without the module (an older store build, iOS): nothing asked, the store page instead.
  await expect(checkPlayUpdate()).resolves.toBeUndefined();
  await expect(startPlayUpdate()).resolves.toBe('unavailable');
});

it('offers what Google Play would install at once, beside the catalog, until it is dismissed', () => {
  const play = { state: 'available', build: 1019 } as const;
  // Google Play serves 1019 while the catalog still holds it back: offered.
  expect(storeOffer(play, undefined, undefined, 'android')).toBe(1019);
  expect(storeOffer({ state: 'started', build: 1019 }, undefined, undefined, 'android')).toBe(1019);
  // The newer of the two.
  expect(storeOffer(play, phone, undefined, 'android')).toBe(1019);
  expect(storeOffer(play, { ...phone, build: 1020 }, undefined, 'android')).toBe(1020);
  // Play has nothing, or could not be asked: the catalog's.
  expect(storeOffer({ state: 'none', build: 0 }, phone, undefined, 'android')).toBe(1014);
  expect(storeOffer(undefined, phone, undefined, 'android')).toBe(1014);
  expect(storeOffer(undefined, undefined, undefined, 'android')).toBeUndefined();
  // Dismissed (the catalog's offer comes already filtered), and never on iOS.
  expect(storeOffer(play, undefined, 1019, 'android')).toBeUndefined();
  expect(storeOffer(play, undefined, 1018, 'android')).toBe(1019);
  expect(storeOffer(play, phone, undefined, 'ios')).toBeUndefined();
});
