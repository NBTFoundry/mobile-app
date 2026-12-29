// SPDX-License-Identifier: MPL-2.0
/** Downloads from the catalog into the library, one at a time, for every screen that shows
 * them: the list and the application's page see the same progress. */
import { useSyncExternalStore } from 'react';
import { describeError } from '../car/messages';
import type { CarRecord } from './cars';
import type { CatalogApp, CatalogRelease } from './catalog';
import { downloadPackage, downloadRelease } from './download';
import { refusePatch, type LibraryEntry } from './library';
import { patchFor } from './patches';

/** Under way (0 to 1), or why the last one failed. */
export type DownloadState = { fraction: number } | { problem: string };

let states: Readonly<Record<string, DownloadState>> = {};
let queue: Promise<void> = Promise.resolve();
let library: { get: () => LibraryEntry[]; set: (entries: LibraryEntry[]) => void } | undefined;
const listeners = new Set<() => void>();

function put(app: string, state: DownloadState | undefined): void {
  const { [app]: _old, ...rest } = states;
  states = state ? { ...rest, [app]: state } : rest;
  listeners.forEach(listener => listener());
}

/** Where downloads read the library as it is now, and put it once they have added to it. */
export function bindLibrary(get: () => LibraryEntry[], set: (entries: LibraryEntry[]) => void): void {
  library = { get, set };
}

export const isDownloading = (state: DownloadState | undefined): state is { fraction: number } =>
  !!state && 'fraction' in state;

/** The library as it is now, after the downloads that ended. */
export const heldLibrary = (): LibraryEntry[] => library?.get() ?? [];

const running = new Map<string, Promise<boolean>>();

/** Starts the download unless it already runs; it waits for the one before it. Whether it
 * ended in the library. For a car that takes a patch of the release, only the patch. */
export function startDownload(app: CatalogApp, release: CatalogRelease, car?: CarRecord): Promise<boolean> {
  const already = running.get(app.id);
  if (already) return already;
  put(app.id, { fraction: 0 });
  const done = queue.then(async () => {
    try {
      if (!library) throw new Error('no library');
      const result = await downloadRelease(library.get(), app, release,
        progress => put(app.id, { fraction: progress.done / Math.max(progress.total, 1) }),
        patchFor(release, app.id, car, library.get()));
      library.set(result.entries);
      put(app.id, undefined);
      return true;
    } catch (error) {
      put(app.id, { problem: describeError(error) });
      return false;
    } finally {
      running.delete(app.id);
    }
  });
  running.set(app.id, done);
  queue = done.then(() => undefined);
  return done;
}

/** The package of an entry held only as a patch, for a car that cannot use the patch: downloaded
 * in the patch's place, in the action that needs it. Without a connection the patch stays marked,
 * and the package is what the application's page downloads next. */
export function fetchFull(entry: LibraryEntry, onFraction: (fraction: number) => void): Promise<LibraryEntry> {
  const done = queue.then(async () => {
    const { patch } = entry;
    if (!library || !patch) throw new Error('no patch');
    library.set(await refusePatch(library.get(), entry.sha256));
    const added = await downloadPackage(library.get(), entry.info.app, patch.unit, patch.full,
      progress => onFraction(progress.done / Math.max(progress.total, 1)));
    library.set(added.entries);
    return added.entries.find(e => e.sha256 === entry.sha256 && !e.patch)!;
  });
  queue = done.then(() => undefined, () => undefined);
  return done;
}

export function useDownloads(): Readonly<Record<string, DownloadState>> {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => states);
}
