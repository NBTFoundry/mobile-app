// SPDX-License-Identifier: MPL-2.0
/** Package files copied into the app's storage, indexed by their manifest. Shared by all cars:
 * one version of each application per head unit (protocol/platform.ts). */
import { Directory, File, Paths } from 'expo-file-system';
import { CarLink } from '../../modules/car-link';
import { extractPackageIcon } from '../protocol/packageIcon';
import { compareU64, fromHex } from '../protocol/bytes';
import { HEAD_READ, parsePackageHead, type PackageInfo } from '../protocol/packageHeader';
import { carPlatform, platformOf, runsOn } from '../protocol/platform';
import type { CarApp, CarManager } from '../protocol/replies';
import { inspectPatch, readHeldPatch, type HeldPatch } from './patches';

export type LibraryEntry = {
  /** The package's; with `patch`, not on the phone. */
  sha256: string;
  fileName: string;
  /** On the phone: the package's, or its patch's. */
  size: number;
  addedAt: number;
  /** From the manifest; unverified until a car has verified the package. */
  info: PackageInfo;
  /** Only a patch of the package is on this phone (store/patches.ts). */
  patch?: HeldPatch;
};

const dir = () => new Directory(Paths.document, 'library');
const indexFile = () => new File(dir(), 'index.json');
export const packageFile = (sha256: string) => new File(dir(), `${sha256}.nbt`);
const patchFile = (sha256: string) => new File(dir(), `${sha256}.nbtd`);
const fileOf = (entry: LibraryEntry) => (entry.patch ? patchFile(entry.patch.sha256) : packageFile(entry.sha256));
/** What is sent to a car for an entry: its package, or the patch held of it. */
export const heldFile = (entry: LibraryEntry) => ({ uri: fileOf(entry).uri, size: entry.size,
  sha256: entry.patch?.sha256 ?? entry.sha256 });
const excludeLibrary = () => {
  try {
    CarLink.excludeFromBackup?.(dir().uri);
  } catch {
    // Best-effort on iOS.
  }
};

export class LibraryError extends Error {
  constructor(readonly code: 'not-a-package' | 'unreadable' | 'storage') {
    super(code);
    this.name = 'LibraryError';
  }
}

/** Reads a file the app can access and checks its header. */
export async function inspectPackage(uri: string): Promise<{ size: number; sha256: string; info: PackageInfo }> {
  let inspected;
  try {
    inspected = await CarLink.inspect(uri, HEAD_READ);
  } catch {
    throw new LibraryError('unreadable');
  }
  try {
    const head = fromHex(inspected.head);
    const info = parsePackageHead(head, inspected.size);
    if (CarLink.readRange) {
      const presentation = await extractPackageIcon(head, inspected.size, inspected.sha256,
        async (offset, length) => fromHex(await CarLink.readRange!(uri, offset, length)));
      if (presentation?.name) info.displayName = presentation.name;
    }
    return { size: inspected.size, sha256: inspected.sha256, info };
  } catch {
    throw new LibraryError('not-a-package');
  }
}

export async function loadLibrary(): Promise<LibraryEntry[]> {
  try {
    const file = indexFile();
    if (!file.exists) return [];
    excludeLibrary();
    const raw = JSON.parse(await file.text()) as unknown;
    if (!Array.isArray(raw)) return [];
    const entries: LibraryEntry[] = [];
    for (const item of raw.slice(0, 200) as Partial<LibraryEntry>[]) {
      if (typeof item?.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(item.sha256)
        || typeof item.fileName !== 'string' || typeof item.addedAt !== 'number') continue;
      try {
        if (item.patch) {
          const app = String((item as { app?: unknown }).app);
          const patch = readHeldPatch(item.patch, app);
          if (!patch || patch.full.sha256 !== item.sha256 || !patchFile(patch.sha256).exists) continue;
          entries.push({ sha256: item.sha256, fileName: item.fileName.slice(0, 80), size: patch.size, addedAt: item.addedAt,
            info: await inspectPatch(patchFile(patch.sha256).uri, app, patch), patch });
          continue;
        }
        const stored = packageFile(item.sha256);
        if (!stored.exists) continue;
        const checked = await inspectPackage(stored.uri);
        if (checked.sha256 !== item.sha256) continue;
        entries.push({ sha256: item.sha256, fileName: item.fileName.slice(0, 80), size: checked.size,
          addedAt: item.addedAt, info: checked.info });
      } catch {
        continue;
      }
    }
    return await keepNewest(entries);
  } catch {
    return [];
  }
}

/** Libraries from before one version per application: the newest of each stays. */
async function keepNewest(entries: LibraryEntry[]): Promise<LibraryEntry[]> {
  const kept = entries.filter(e => newest(entries.filter(o => samePlace(o.info, e.info))) === e);
  if (kept.length === entries.length) return entries;
  try {
    await save(kept);
  } catch {
    return entries;
  }
  forget(entries.filter(e => !kept.includes(e)));
  return kept;
}

function forget(dropped: LibraryEntry[]): void {
  for (const entry of dropped) {
    try {
      const file = fileOf(entry);
      if (file.exists) file.delete();
    } catch {
      // The index no longer lists it.
    }
  }
}

async function save(entries: LibraryEntry[]): Promise<void> {
  try {
    if (!dir().exists) dir().create({ intermediates: true });
    excludeLibrary();
    await indexFile().write(JSON.stringify(entries.map(({ sha256, fileName, addedAt, patch, info }) => ({ sha256, fileName, addedAt,
      ...(patch ? { patch, app: info.app } : {}) }))));
  } catch {
    throw new LibraryError('storage');
  }
}

export type AddOutcome = {
  entries: LibraryEntry[];
  /** `replaced`: another version of the application left, newer or older. */
  outcome: 'added' | 'already' | 'replaced';
  /** The version replaced. */
  other?: LibraryEntry;
};

/** Copies a picked file (already in the app's cache) into the library. The library keeps one
 * version per application and head unit, the one added last: an older one too, to go back to it
 * (`inspected`: the file's check, already made). */
export async function addPackage(entries: LibraryEntry[], cacheUri: string, fileName: string,
  inspected?: Awaited<ReturnType<typeof inspectPackage>>): Promise<AddOutcome> {
  const checked = inspected ?? await inspectPackage(cacheUri);
  return keep(entries, cacheUri, { sha256: checked.sha256,
    fileName: fileName.replace(/[^\x20-\x7e]/g, '').slice(0, 80) || 'package.nbt',
    size: checked.size, addedAt: Date.now(), info: checked.info });
}

/** Adds a downloaded patch, which stands for the package it gives. */
export async function addPatch(entries: LibraryEntry[], cacheUri: string, app: string, patch: HeldPatch): Promise<AddOutcome> {
  let info;
  try {
    info = await inspectPatch(cacheUri, app, patch);
  } catch {
    throw new LibraryError('not-a-package');
  }
  return keep(entries, cacheUri, { sha256: patch.full.sha256, fileName: patch.full.name, size: patch.size,
    addedAt: Date.now(), info, patch });
}

/** Notes that a car could not use the patch: the package's file is downloaded next. */
export async function refusePatch(entries: LibraryEntry[], sha256: string): Promise<LibraryEntry[]> {
  const next = entries.map(e => (e.sha256 === sha256 && e.patch ? { ...e, patch: { ...e.patch, refused: true } } : e));
  await save(next);
  return next;
}

async function keep(entries: LibraryEntry[], cacheUri: string, entry: LibraryEntry): Promise<AddOutcome> {
  if (entries.some(e => e.sha256 === entry.sha256 && !e.patch)) return { entries, outcome: 'already' };
  const same = (e: LibraryEntry) => samePlace(e.info, entry.info);
  const held = newest(entries.filter(same));
  try {
    if (!dir().exists) dir().create({ intermediates: true });
    excludeLibrary();
    const target = fileOf(entry);
    if (target.exists) target.delete();
    await new File(cacheUri).move(target);
  } catch {
    throw new LibraryError('storage');
  }
  const replaced = entries.filter(same);
  const at = entries.findIndex(same);
  const next = entries.filter(e => !replaced.includes(e));
  next.splice(at < 0 ? next.length : at, 0, entry);
  await save(next);
  forget(replaced.filter(e => fileOf(e).uri !== fileOf(entry).uri));
  return { entries: next, outcome: held ? 'replaced' : 'added', other: held };
}

export async function removePackage(entries: LibraryEntry[], sha256: string): Promise<LibraryEntry[]> {
  const next = entries.filter(e => e.sha256 !== sha256);
  await save(next);
  forget(entries.filter(e => e.sha256 === sha256));
  return next;
}

/** How the app names an application id: the manager's own releases are "NBT Manager". */
export function appLabel(app: string): string {
  return app === 'manager' ? 'NBT Manager' : app;
}

/** Packages of one application made for one head unit: the library keeps one of them. */
const samePlace = (a: PackageInfo, b: PackageInfo): boolean =>
  a.app === b.app && platformOf(a) === platformOf(b);

/** By sequence; the later added on a tie. */
const newest = (entries: LibraryEntry[]): LibraryEntry | undefined =>
  [...entries].sort((a, b) => compareU64(b.info.sequence, a.info.sequence) || b.addedAt - a.addedAt)[0];

/** The newest library package for an application. `platform`: only those that run on that head
 * unit (else any). */
export function newestFor(entries: LibraryEntry[], app: string, platform?: string): LibraryEntry | undefined {
  return newest(entries.filter(e => e.info.app === app && (platform === undefined || runsOn(e.info, platform))));
}

/** True when the library holds a higher sequence than the car runs, for its head unit. */
export function updateAvailable(entries: LibraryEntry[], app: CarApp, platform?: string): boolean {
  const held = newestFor(entries, app.id, platform);
  return !!held && compareU64(held.info.sequence, app.sequence) > 0;
}

/** The manager release to send to a car: the newest, when it is newer than the car runs (or the
 * car's release is unknown). */
export function managerChoice(entries: LibraryEntry[], car: CarManager | null | undefined): LibraryEntry | undefined {
  const held = newestFor(entries, 'manager', carPlatform({ manager: car }));
  return held && (!car || compareU64(held.info.sequence, car.sequence) > 0) ? held : undefined;
}
