// SPDX-License-Identifier: MPL-2.0
/** A newer store build of this app: what updates cannot bring (a new native side,
 * docs/updates.md). On Android, Google Play itself says when it would install one on this phone
 * (store builds with modules/play-update): offered at once. Otherwise the catalog: it names the
 * newest Play build (`phone`), and a newer one it holds back while Google Play may still review
 * it (`phoneNext`), offered here once the hold has passed, whether or not the catalog was built
 * again since. On iOS, the catalog's TestFlight build (`ios`): Apple says when it reached the
 * testers, so no hold. Android build codes distinguish releases that share the same runtime.
 * No React here: tests use it. */
import type { PlayAnswer } from '../../modules/play-update';
import type { Catalog, CatalogPhone, CatalogPhoneNext } from './catalog';

export const STORE_URL = 'market://details?id=org.nbtfoundry.manager';
/** The app's GitHub releases: each store build's carries Google Play's own APK (same signature as
 * the Play app), for phones without Google Play. */
export const RELEASES_URL = 'https://github.com/NBTFoundry/mobile-app/releases';
/** TestFlight's public link: opens the app's page in TestFlight, with its Update button. */
export const TESTFLIGHT_URL = 'https://testflight.apple.com/join/qFBAC9W4';

const VERSION = /^\d{1,3}\.\d{1,3}\.\d{1,3}$/;

function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
}

/** Where a phone without Google Play gets the store build `version`: its GitHub release, or the
 * latest one when the version is not known. */
export function apkReleaseUrl(version: string | undefined): string {
  return version && VERSION.test(version) ? `${RELEASES_URL}/tag/v${version}` : `${RELEASES_URL}/latest`;
}

/** How long after the catalog first saw a build it is offered (the catalog's PHONE_HOLD). */
export const STORE_HOLD_MS = 3 * 3_600_000;

/** The newest build the catalog lets the phone offer at `now`. */
export function newestStoreBuild(phone: CatalogPhone | undefined, next: CatalogPhoneNext | undefined,
  now: number): CatalogPhone | undefined {
  if (!next || now - next.seen < STORE_HOLD_MS || (phone && phone.build >= next.build)) return phone;
  return { version: next.version, build: next.build, runtime: next.runtime };
}

/** The catalog's newest store build for this platform (`os`: `Platform.OS`) at `now`: Google
 * Play's on Android, TestFlight's on iOS. */
export function catalogStoreBuild(catalog: Pick<Catalog, 'phone' | 'phoneNext' | 'ios'> | undefined, os: string,
  now: number): CatalogPhone | undefined {
  if (os === 'android') return newestStoreBuild(catalog?.phone, catalog?.phoneNext, now);
  return os === 'ios' ? catalog?.ios : undefined;
}

/** The build to offer: newer than the installed Android build code if known, otherwise on a
 * different runtime. The version and dismissal checks also apply. Debug and kit builds have
 * no runtime to offer updates from. */
export function storeBuildToOffer(phone: CatalogPhone | undefined, runtime: string | undefined,
  dismissed: number | undefined, installedBuild?: number): CatalogPhone | undefined {
  if (!phone || !runtime) return undefined;
  const hasBuild = installedBuild !== undefined && Number.isSafeInteger(installedBuild) && installedBuild > 0;
  if (hasBuild ? phone.build <= installedBuild : phone.runtime === runtime) return undefined;
  if (dismissed !== undefined && dismissed >= phone.build) return undefined;
  const version = runtime.slice(0, runtime.indexOf('-'));
  if (!VERSION.test(version) || compareVersions(version, phone.version) > 0) return undefined;
  return phone;
}

/** The build number the bar offers: Google Play's (`play`, Android: it would install that build
 * now) or the catalog's (`fromCatalog`, from storeBuildToOffer), the newer one not dismissed. */
export function storeOffer(play: PlayAnswer | undefined, fromCatalog: CatalogPhone | undefined,
  dismissed: number | undefined): number | undefined {
  const fromPlay = play && play.state !== 'none' && (dismissed === undefined || dismissed < play.build)
    ? play.build : undefined;
  if (fromPlay === undefined) return fromCatalog?.build;
  return fromCatalog === undefined ? fromPlay : Math.max(fromPlay, fromCatalog.build);
}
