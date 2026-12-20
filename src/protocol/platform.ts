// SPDX-License-Identifier: MPL-2.0
/** The head units NBT Manager runs on, as packages, releases, the car (`GET /v1/manager`) and the
 * catalog name them. A file runs only on its own unit: the phone never offers or sends one to a car
 * of the other kind (the car refuses it too). */
import type { PackageInfo } from './packageHeader';

/** NBT Evo (ARMv7): every car before the original NBT's, and the unit a reply or file that names
 * none is for. */
export const EVO = 'qnx6.5-armv7le';
/** The original NBT (x86). */
export const ORIGINAL_NBT = 'qnx6.5-x86';
export const PLATFORMS: readonly string[] = [EVO, ORIGINAL_NBT];

/** A platform id as the car or the catalog may name one (unknown ones included, for later units). */
export const PLATFORM_ID = /^[a-z0-9._-]{1,48}$/;

/** The unit a package or release runs on; one read before the phone named it is NBT Evo's. */
export const platformOf = (info: Pick<PackageInfo, 'platform'>): string => info.platform ?? EVO;

/** The unit a car is, from its NBT Manager: one that does not name it (every manager before the
 * original NBT's, or one not read) is an NBT Evo. */
export const carPlatform = (car: { manager?: { platform?: string } | null } | undefined): string =>
  car?.manager?.platform ?? EVO;

/** Why files cannot go to a car: one is for another head unit, NBT Evo (`for-evo`) or the original
 * NBT (`for-original-nbt`); undefined when all are its own. */
export function otherUnit(car: Parameters<typeof carPlatform>[0], files: Pick<PackageInfo, 'platform'>[]):
  'for-evo' | 'for-original-nbt' | undefined {
  const other = files.find(info => platformOf(info) !== carPlatform(car));
  return !other ? undefined : platformOf(other) === EVO ? 'for-evo' : 'for-original-nbt';
}
