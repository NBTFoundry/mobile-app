// SPDX-License-Identifier: MPL-2.0
/**
 * Which NBT Manager release Install and Update send. The store app carries
 * none: it sends the one in the library, downloaded from the catalog, so a new
 * manager release needs no new build or update of the app, and the phone keeps
 * one copy for the installer and for a paired car. The installer core checks
 * the file's signature against its built-in key and reads it where it lies. A
 * kit build has a release built in, which a newer one in the library replaces.
 */
import { compareU64 } from '../protocol/bytes';
import { EVO, ORIGINAL_NBT } from '../protocol/platform';
import { catalogApps, releaseFor, type Catalog, type CatalogApp, type CatalogRelease, type Reads } from '../store/catalog';
import { newestFor, type LibraryEntry } from '../store/library';

/** A release as the installer core reports it. */
export type CoreRelease = { available: boolean; version: string; sequence: number };
/** The built-in release, whether the core has the key to check a file with, and the release
 * formats it reads (absent from builds before NBTRLS4: up to NBTRLS3). */
export type BuiltIn = CoreRelease & { files: boolean; formats?: string[] };

const CORE_FORMATS = ['NBTRLS1', 'NBTRLS2', 'NBTRLS3'];

export type InstallRelease = CoreRelease & {
  /** The library file to send; null for the built-in release, or when there is none. */
  file: string | null;
};

const text = (sequence: number) => String(Math.trunc(sequence));

/** `check` asks the installer core about a library file; `fileOf` gives an entry's location;
 * `platform`: the head unit's, once the core has read it (a kit's built-in release is NBT Evo's). */
export function installRelease(built: BuiltIn, library: LibraryEntry[],
  check: (file: string) => CoreRelease, fileOf: (entry: LibraryEntry) => string, platform: string = EVO): InstallRelease {
  if (platform !== EVO) built = { ...built, available: false, version: '', sequence: 0 };
  // A patch needs the manager it was made from; the installer sends whole releases only.
  const held = newestFor(library.filter(e => !e.patch), 'manager', platform);
  if (built.files && held && (!built.available || compareU64(held.info.sequence, text(built.sequence)) > 0)) {
    const file = fileOf(held);
    const checked = check(file);
    if (checked.available && (!built.available || checked.sequence > built.sequence)) {
      return { available: true, version: checked.version, sequence: checked.sequence, file };
    }
  }
  return { available: built.available, version: built.version, sequence: built.sequence, file: null };
}

/** A first install's oldest sensible release on a head unit whose stable one lacks fixes it needs (NBT:
 * the menu's, 0.60.6; the installer core's `stable_from`): until one from there on is stable, the
 * beta that has them. */
const STABLE_FROM: Record<string, string> = { [ORIGINAL_NBT]: '60006' };

function firstInstall(app: CatalogApp, betas: boolean, platform: string, reads: Reads): CatalogRelease | undefined {
  const release = releaseFor(app, betas, reads);
  const from = STABLE_FROM[platform];
  const has = (r: CatalogRelease | undefined) => !!from && !!r && compareU64(r.sequence, from) >= 0;
  if (betas || !from || has(release)) return release;
  const beta = releaseFor(app, true, reads);
  return has(beta) ? beta : release;
}

/** The catalog's release to download for a head unit: the phone holds none to send, or an older one. */
export function newerOnline(catalog: Catalog | undefined, betas: boolean, built: BuiltIn, chosen: InstallRelease,
  platform: string = EVO): { app: CatalogApp; release: CatalogRelease } | undefined {
  const app = built.files ? catalogApps(catalog, platform).find(a => a.id === 'manager') : undefined;
  const formats = built.formats ?? CORE_FORMATS;
  const release = app && firstInstall(app, betas, platform, format => format === undefined || formats.includes(format));
  return app && release && (!chosen.available || compareU64(release.sequence, text(chosen.sequence)) > 0)
    ? { app, release } : undefined;
}
