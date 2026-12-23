// SPDX-License-Identifier: MPL-2.0
/** The head units NBT Manager runs on, as packages, releases, the car (`GET /v1/manager`) and the
 * catalog name them. A file runs only on its own unit, and one for NBT EVO that nbt-runner runs on
 * an EntryNav2 too: the phone never offers or sends another to a car (the car refuses it too). */
import type { PackageInfo } from './packageHeader';

/** NBT EVO (ARMv7): every car before the NBT's, and the unit a reply or file that names
 * none is for. */
export const EVO = 'qnx6.5-armv7le';
/** The NBT (x86). */
export const ORIGINAL_NBT = 'qnx6.5-x86';
/** The EntryNav2 (Linux, ARMv7). */
export const ENTRYNAV2 = 'linux3.12-armv7hf';
export const PLATFORMS: readonly string[] = [EVO, ORIGINAL_NBT, ENTRYNAV2];

/** A platform id as the car or the catalog may name one (unknown ones included, for later units). */
export const PLATFORM_ID = /^[a-z0-9._-]{1,48}$/;

/** Another unit's name, as its files are labelled; undefined for NBT EVO's and unknown ones. */
export const unitName = (platform: string): string | undefined =>
  platform === ORIGINAL_NBT ? 'NBT' : platform === ENTRYNAV2 ? 'EntryNav2' : undefined;

type FileUnit = Pick<PackageInfo, 'platform' | 'runner'>;

/** The unit a package or release is made for; one read before the phone named it is NBT EVO's. */
export const platformOf = (info: Pick<PackageInfo, 'platform'>): string => info.platform ?? EVO;

/** Whether a package or release runs on a unit: its own, or NBT EVO's on an EntryNav2 when
 * nbt-runner runs it (capability `runner`). */
export const runsOn = (info: FileUnit, platform: string): boolean =>
  platformOf(info) === platform || (platform === ENTRYNAV2 && platformOf(info) === EVO && info.runner === true);

/** The unit a car is, from its NBT Manager: one that does not name it (every manager before the
 * NBT's, or one not read) is an NBT EVO. */
export const carPlatform = (car: { manager?: { platform?: string } | null } | undefined): string =>
  car?.manager?.platform ?? EVO;

/** Why files cannot go to a car: the unit one of them is for instead; undefined when all run
 * on it. */
export function otherUnit(car: Parameters<typeof carPlatform>[0], files: FileUnit[]):
  'for-evo' | 'for-original-nbt' | 'for-entrynav2' | undefined {
  const other = files.find(info => !runsOn(info, carPlatform(car)));
  if (!other) return undefined;
  const unit = platformOf(other);
  return unit === EVO ? 'for-evo' : unit === ENTRYNAV2 ? 'for-entrynav2' : 'for-original-nbt';
}
