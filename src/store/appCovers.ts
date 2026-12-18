// SPDX-License-Identifier: MPL-2.0
/** An application's screenshot (the catalog's `cover`): fetched from the catalog's own site
 * when the application's page in Discover opens, checked against the catalog's digest, then
 * kept in the cache. WebP only. */
import { Directory, File, Paths } from 'expo-file-system';
import { bodyDigest } from '../protocol/signing';

export const COVER_MAX = 400 * 1024;
export type AppCover = { uri: string; sha256: string };

const dir = () => new Directory(Paths.cache, 'app-covers');
const file = (sha256: string) => new File(dir(), `${sha256}.webp`);

/** The catalog's `cover` and `coverSha256`: a picture under the site's `screens/`, with its digest. */
export function parseCover(cover: unknown, digest: unknown): AppCover | undefined {
  if (typeof cover !== 'string' || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)
    || !/^screens\/[a-z0-9_-]{1,48}\.webp$/.test(cover)) return undefined;
  return { uri: `https://nbtfoundry.github.io/${cover}`, sha256: digest };
}

/** A WebP file of a bounded size, whose RIFF header gives its own length. */
export function validCover(bytes: Uint8Array): boolean {
  if (bytes.length < 20 || bytes.length > COVER_MAX) return false;
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
  return tag(0) === 'RIFF' && tag(8) === 'WEBP' && size + 8 === bytes.length;
}

/** The picture in the cache, when it is there. */
export const coverFile = (cover: AppCover): string | undefined =>
  (/^[0-9a-f]{64}$/.test(cover.sha256) && file(cover.sha256).exists ? file(cover.sha256).uri : undefined);

const inFlight = new Map<string, Promise<string | undefined>>();

/** The picture's file, fetched when the cache lacks it; undefined when it cannot be had. */
export function catalogCover(cover: AppCover): Promise<string | undefined> {
  const cached = coverFile(cover);
  if (cached) return Promise.resolve(cached);
  const running = inFlight.get(cover.sha256);
  if (running) return running;
  const task = (async () => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      if (!/^https:\/\/nbtfoundry\.github\.io\/screens\/[a-z0-9_-]{1,48}\.webp$/.test(cover.uri)) return undefined;
      const response = await fetch(cover.uri, { signal: abort.signal });
      if (!response.ok || Number(response.headers.get('content-length')) > COVER_MAX) return undefined;
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!validCover(bytes) || bodyDigest(bytes) !== cover.sha256) return undefined;
      if (!dir().exists) dir().create({ intermediates: true });
      file(cover.sha256).write(bytes);
      return file(cover.sha256).uri;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
      inFlight.delete(cover.sha256);
    }
  })();
  inFlight.set(cover.sha256, task);
  return task;
}
