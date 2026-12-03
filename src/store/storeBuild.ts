// SPDX-License-Identifier: MPL-2.0
/** A newer build of this app on Google Play: what updates cannot bring (a new native side,
 * docs/updates.md). The catalog names the newest build (`phone`); the running build is known
 * by its runtime. Android only: an iOS build has a runtime of its own, and the catalog names
 * no App Store build yet. No React here: tests use it. */
import type { CatalogPhone } from './catalog';

export const STORE_URL = 'market://details?id=org.nbtfoundry.manager';
export const STORE_WEB_URL = 'https://play.google.com/store/apps/details?id=org.nbtfoundry.manager';

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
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
