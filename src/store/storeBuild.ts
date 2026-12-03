// SPDX-License-Identifier: MPL-2.0
/** A newer build of this app on Google Play: what updates cannot bring (a new native side,
 * docs/updates.md). Google Play itself says when it would install one on this phone (store
 * builds with modules/play-update): offered at once. Otherwise the catalog: it names the newest
 * build (`phone`), and a newer one it holds back while Google Play may still review it
 * (`phoneNext`), offered here once the hold has passed, whether or not the catalog was built
 * again since. The running build is known by its runtime. Android only: an iOS build has a
 * runtime of its own, and the catalog names no App Store build yet. No React here: tests use it. */
import type { PlayAnswer } from '../../modules/play-update';
import type { CatalogPhone, CatalogPhoneNext } from './catalog';

export const STORE_URL = 'market://details?id=org.nbtfoundry.manager';
export const STORE_WEB_URL = 'https://play.google.com/store/apps/details?id=org.nbtfoundry.manager';

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/** How long after the catalog first saw a build it is offered (the catalog's PHONE_HOLD). */
export const STORE_HOLD_MS = 3 * 3_600_000;

/** The newest build the catalog lets the phone offer at `now`. */
export function newestStoreBuild(phone: CatalogPhone | undefined, next: CatalogPhoneNext | undefined,
  now: number): CatalogPhone | undefined {
  if (!next || now - next.seen < STORE_HOLD_MS || (phone && phone.build >= next.build)) return phone;
  return { version: next.version, build: next.build, runtime: next.runtime };
}

/** The build to offer: on another runtime than `runtime` (this build's; undefined in debug and
 * kit builds, which never come from the store), not an older version than this one, and not
 * dismissed (`dismissed`: the newest build the user dismissed); `os` is `Platform.OS`. */
export function storeBuildToOffer(phone: CatalogPhone | undefined, runtime: string | undefined,
  dismissed: number | undefined, os: string): CatalogPhone | undefined {
  if (os !== 'android' || !phone || !runtime || phone.runtime === runtime) return undefined;
  if (dismissed !== undefined && dismissed >= phone.build) return undefined;
  const version = runtime.slice(0, runtime.indexOf('-'));
  if (!VERSION.test(version) || compareVersions(version, phone.version) > 0) return undefined;
  return phone;
}

/** The version code the bar offers: Google Play's (`play`, it would install that build now) or the
 * catalog's (`fromCatalog`, from storeBuildToOffer), the newer one not dismissed. */
export function storeOffer(play: PlayAnswer | undefined, fromCatalog: CatalogPhone | undefined,
  dismissed: number | undefined, os: string): number | undefined {
  if (os !== 'android') return undefined;
  const fromPlay = play && play.state !== 'none' && (dismissed === undefined || dismissed < play.build)
    ? play.build : undefined;
  if (fromPlay === undefined) return fromCatalog?.build;
  return fromCatalog === undefined ? fromPlay : Math.max(fromPlay, fromCatalog.build);
}
