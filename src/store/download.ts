// SPDX-License-Identifier: MPL-2.0
/** Downloads a catalog release into the library, or the patch of it a car takes: each file checked against the catalog (size,
 * SHA-256, application, sequence and head unit) before the library takes it. The car verifies the signature. */
import { File, Paths } from 'expo-file-system';
import { platformOf, runsOn } from '../protocol/platform';
import { CatalogError, type CatalogApp, type CatalogDelta, type CatalogFile, type CatalogRelease } from './catalog';
import { addPackage, addPatch, inspectPackage, type AddOutcome, type LibraryEntry } from './library';

/** Bytes written of all the release's files, and their total. */
export type DownloadProgress = { done: number; total: number };

async function fetchFile(url: string, target: File, size: number, onBytes: (n: number) => void): Promise<void> {
  const abort = new AbortController();
  let tooLarge = false;
  try {
    await File.downloadFileAsync(url, target, {
      idempotent: true,
      signal: abort.signal,
      onProgress: ({ bytesWritten }) => {
        if (bytesWritten > size) {
          tooLarge = true;
          abort.abort();
        }
        onBytes(Math.min(bytesWritten, size));
      },
    });
  } catch {
    throw new CatalogError(tooLarge ? 'mismatch' : 'download');
  }
}

type Added = { entries: LibraryEntry[]; outcomes: AddOutcome[] };

/** Fetches a file into the cache and hands it over; nothing of it stays there. */
async function fetched<T>(file: { url: string; size: number; sha256: string }, onProgress: (progress: DownloadProgress) => void,
  take: (uri: string) => Promise<T>): Promise<T> {
  const target = new File(Paths.cache, `download-${file.sha256}.part`);
  try {
    await fetchFile(file.url, target, file.size, n => onProgress({ done: n, total: file.size }));
    return await take(target.uri);
  } finally {
    try {
      if (target.exists) target.delete();
    } catch {
      // The cache folder is the system's to clear.
    }
  }
}

/** The package itself, checked against the catalog before the library takes it. */
export const downloadPackage = (entries: LibraryEntry[], app: string, unit: string, file: CatalogFile,
  onProgress: (progress: DownloadProgress) => void = () => {}): Promise<AddOutcome> =>
  fetched(file, onProgress, async uri => {
    const checked = await inspectPackage(uri);
    if (checked.size !== file.size || checked.sha256 !== file.sha256 || checked.info.app !== app
      || checked.info.sequence !== file.sequence || checked.info.version !== file.version || !runsOn(checked.info, unit)) {
      throw new CatalogError('mismatch');
    }
    return addPackage(entries, uri, file.name, checked);
  });

/** `delta`: the patch a car takes in place of the package (patchFor); a patch that cannot be had,
 * whatever the reason, leaves the package to be downloaded. */
export async function downloadRelease(entries: LibraryEntry[], app: CatalogApp, release: CatalogRelease,
  onProgress: (progress: DownloadProgress) => void = () => {}, delta?: CatalogDelta): Promise<Added> {
  const file = release.files[0]!;
  const unit = platformOf(app);
  if (delta) {
    try {
      const { url: _url, ...patch } = delta;
      const added = await fetched(delta, onProgress, uri => addPatch(entries, uri, app.id,
        { ...patch, full: file, unit, compat: release.compat }));
      return { entries: added.entries, outcomes: [added] };
    } catch {
      onProgress({ done: 0, total: file.size });
    }
  }
  const added = await downloadPackage(entries, app.id, unit, file, onProgress);
  return { entries: added.entries, outcomes: [added] };
}
