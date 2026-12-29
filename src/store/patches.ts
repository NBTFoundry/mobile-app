// SPDX-License-Identifier: MPL-2.0
/** Patches (the manager's PROTOCOL.md "Patch updates"): the phone downloads, keeps and sends only
 * what changed since the version the car runs. The full file is always there to take its place:
 * for another car, or when the car says it cannot use the patch. */
import { CarLink } from '../../modules/car-link';
import { fromHex, isU64 } from '../protocol/bytes';
import { HEAD_READ, parsePackageHead, type PackageInfo } from '../protocol/packageHeader';
import { parsePatchHead } from '../protocol/patchHeader';
import { PLATFORMS, runsOn } from '../protocol/platform';
import { parseFile, type CatalogDelta, type CatalogFile, type CatalogRelease } from './catalog';
import type { CarRecord } from './cars';
import type { LibraryEntry } from './library';

/** What a library entry the phone holds only a patch of needs to be sent, or replaced by its file. */
export type HeldPatch = {
  sha256: string;
  size: number;
  /** The installed version it was made from; absent: any (NBT Manager's whole release, compressed). */
  from?: string;
  /** A car could not use it: the full file is downloaded next. */
  refused?: boolean;
  /** The full file, in its application's GitHub release, and the head unit it is listed for. */
  full: CatalogFile;
  unit: string;
  compat: string;
};

type PatchCar = Pick<CarRecord, 'manager' | 'apps'>;

const installedVersion = (app: string, car: PatchCar): string | undefined =>
  (app === 'manager' ? car.manager?.version : car.apps?.find(a => a.id === app)?.version);

/** Whether a car takes a patch made from `from` (undefined: from any version). */
const takes = (car: PatchCar | undefined, app: string, from: string | undefined): boolean => {
  const installed = car?.manager?.patches ? installedVersion(app, car) : undefined;
  return installed !== undefined && (from === undefined || from === installed);
};

/** The patch to download for a car in place of a release's file: the smallest it takes, when it
 * takes one and refused none of this release before. */
export function patchFor(release: CatalogRelease, app: string, car: PatchCar | undefined,
  library: LibraryEntry[]): CatalogDelta | undefined {
  const file = release.files[0];
  if (!file || library.some(e => e.sha256 === file.sha256 && e.patch?.refused)) return undefined;
  return (release.deltas ?? []).filter(d => d.size < file.size && takes(car, app, d.from))
    .sort((a, b) => a.size - b.size)[0];
}

/** What downloading a release for a car takes, in bytes. */
export const downloadSize = (release: CatalogRelease, app: string, car: PatchCar | undefined,
  library: LibraryEntry[]): number =>
  patchFor(release, app, car, library)?.size ?? release.files.reduce((sum, f) => sum + f.size, 0);

/** Whether what the phone holds can be sent to a car as it is: a full file, or a patch it takes. */
export const readyFor = (entry: LibraryEntry, car: PatchCar | undefined): boolean =>
  !entry.patch || (!entry.patch.refused && takes(car, entry.info.app, entry.patch.from));

/** Reads a downloaded patch and checks that it gives the release's file: what the full package
 * would say of itself. */
export async function inspectPatch(uri: string, app: string, held: HeldPatch): Promise<PackageInfo> {
  const { full } = held;
  const inspected = await CarLink.inspect(uri, HEAD_READ);
  if (inspected.size !== held.size || inspected.sha256 !== held.sha256) throw new Error('patch');
  const head = fromHex(inspected.head);
  const patch = parsePatchHead(head, inspected.size);
  if (patch.app !== app || patch.version !== full.version || patch.whole !== (held.from === undefined)) throw new Error('patch');
  if (app === 'manager') {
    if (patch.size !== full.size || patch.sha256 !== full.sha256) throw new Error('patch');
    return { app, version: full.version, sequence: full.sequence, platform: held.unit, compat: held.compat,
      payloadSize: full.size, payloadSha256: '', settings: [], format: Number(full.format?.slice(6)) || 1 };
  }
  // The new package's own header is in the patch as it is in its full file.
  const info = parsePackageHead(head.subarray(patch.headAt), full.size);
  if (info.app !== app || info.version !== full.version || info.sequence !== full.sequence || info.payloadSize !== patch.size
    || info.payloadSha256 !== patch.sha256 || !runsOn(info, held.unit)) throw new Error('patch');
  return info;
}

/** A stored patch's record, or undefined when anything is off. */
export function readHeldPatch(raw: unknown, app: string): HeldPatch | undefined {
  const p = (raw ?? {}) as Record<string, unknown>;
  const repo = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\//.exec(String((p.full as CatalogFile | undefined)?.url));
  if (typeof p.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(p.sha256) || typeof p.size !== 'number' || !repo
    || (p.from !== undefined && typeof p.from !== 'string') || typeof p.unit !== 'string' || !PLATFORMS.includes(p.unit)
    || typeof p.compat !== 'string') return undefined;
  try {
    const full = parseFile(p.full, repo[1]!, app);
    return isU64(full.sequence) ? { sha256: p.sha256, size: p.size, full, unit: p.unit, compat: p.compat,
      ...(p.from !== undefined ? { from: p.from } : {}), ...(p.refused === true ? { refused: true } : {}) } : undefined;
  } catch {
    return undefined;
  }
}
