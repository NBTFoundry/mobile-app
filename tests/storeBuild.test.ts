// SPDX-License-Identifier: MPL-2.0
/** The Google Play bar: offered on another build than the catalog's newest, until dismissed. */
import { checkPlayUpdate, parsePlayAnswer, startPlayUpdate } from '../modules/play-update';
import { parsePhone, parsePhoneNext } from '../src/store/catalog';
import {
  apkReleaseUrl, catalogStoreBuild, newestStoreBuild, STORE_HOLD_MS, storeBuildToOffer, storeOffer,
} from '../src/store/storeBuild';

jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));
jest.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }));
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));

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
  expect(storeBuildToOffer(phone, '0.4.0-6bd4c6d01a0e', undefined)).toEqual(phone);
  expect(storeBuildToOffer(phone, '0.3.0-0123456789ab', undefined)).toEqual(phone);
  // This build, a newer version than the catalog knows, a debug or kit build: nothing.
  expect(storeBuildToOffer(phone, phone.runtime, undefined)).toBeUndefined();
  expect(storeBuildToOffer(phone, '0.5.0-0123456789ab', undefined)).toBeUndefined();
  expect(storeBuildToOffer(phone, undefined, undefined)).toBeUndefined();
  expect(storeBuildToOffer(undefined, '0.3.0-0123456789ab', undefined)).toBeUndefined();
  // Dismissed: hidden until a newer build.
  expect(storeBuildToOffer(phone, '0.3.0-0123456789ab', 1014)).toBeUndefined();
  expect(storeBuildToOffer({ ...phone, build: 1015 }, '0.3.0-0123456789ab', 1014)).toMatchObject({ build: 1015 });
});

it('offers the Google Play build on Android and the TestFlight build on iOS', () => {
  const ios = { version: '0.6.3', build: 5, runtime: '0.6.3-9f2a71cc1825' };
  const catalog = { phone, ios };
  expect(catalogStoreBuild(catalog, 'android', Date.now())).toEqual(phone);
  expect(catalogStoreBuild(catalog, 'ios', Date.now())).toEqual(ios);
  expect(catalogStoreBuild({ phone }, 'ios', Date.now())).toBeUndefined();
  expect(catalogStoreBuild(catalog, 'web', Date.now())).toBeUndefined();
  expect(catalogStoreBuild(undefined, 'android', Date.now())).toBeUndefined();
  // An iPhone on build 4 (another runtime of 0.6.3) is offered 5; on 5 itself, nothing.
  expect(storeOffer(undefined, storeBuildToOffer(ios, '0.6.3-0123456789ab', undefined), undefined)).toBe(5);
  expect(storeOffer(undefined, storeBuildToOffer(ios, ios.runtime, undefined), undefined)).toBeUndefined();
  expect(storeOffer(undefined, storeBuildToOffer(ios, '0.6.3-0123456789ab', 5), 5)).toBeUndefined();
});

it('offers a newer Android build with the same runtime when Play cannot report it', () => {
  const runtime = '0.9.0-5d44e665ebc6';
  const latest = { version: '0.9.0', build: 1028, runtime };
  const fallback = storeBuildToOffer(latest, runtime, undefined, 1027);
  expect(storeOffer({ state: 'none', build: 0 }, fallback, undefined)).toBe(1028);
  expect(storeBuildToOffer(latest, runtime, undefined, 1028)).toBeUndefined();
  expect(storeBuildToOffer(latest, '0.9.0-01fb25a5abc6', undefined, 1029)).toBeUndefined();
  expect(storeBuildToOffer(latest, runtime, 1028, 1027)).toBeUndefined();
  expect(storeBuildToOffer(latest, undefined, undefined, 1027)).toBeUndefined();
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
  expect(storeOffer(play, undefined, undefined)).toBe(1019);
  expect(storeOffer({ state: 'started', build: 1019 }, undefined, undefined)).toBe(1019);
  // The newer of the two.
  expect(storeOffer(play, phone, undefined)).toBe(1019);
  expect(storeOffer(play, { ...phone, build: 1020 }, undefined)).toBe(1020);
  // Play has nothing, or could not be asked: the catalog's.
  expect(storeOffer({ state: 'none', build: 0 }, phone, undefined)).toBe(1014);
  expect(storeOffer(undefined, phone, undefined)).toBe(1014);
  expect(storeOffer(undefined, undefined, undefined)).toBeUndefined();
  // Dismissed (the catalog's offer comes already filtered).
  expect(storeOffer(play, undefined, 1019)).toBeUndefined();
  expect(storeOffer(play, undefined, 1018)).toBe(1019);
});

it('sends a phone without Google Play to the build\'s GitHub release, with its APK', () => {
  expect(apkReleaseUrl('0.12.0')).toBe('https://github.com/NBTFoundry/mobile-app/releases/tag/v0.12.0');
  // Google Play's answer has no version, nor a malformed one: the latest release.
  for (const version of [undefined, '', '0.12', '0.12.0/../x']) {
    expect(apkReleaseUrl(version)).toBe('https://github.com/NBTFoundry/mobile-app/releases/latest');
  }
});
