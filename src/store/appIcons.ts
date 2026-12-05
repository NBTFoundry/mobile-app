// SPDX-License-Identifier: MPL-2.0
/** Content-addressed artwork from the catalog, local packages and the selected car. */
import { Directory, File, Paths } from 'expo-file-system';
import { fromHex } from '../protocol/bytes';
import { bodyDigest } from '../protocol/signing';
export const ICON_MAX = 128 * 1024;
export type AppArtwork = { uri: string; sha256: string };
const dir = () => new Directory(Paths.cache, 'app-icons');
const file = (key: string) => new File(dir(), `${key}.png`);
export const iconFile = (key: string): string | undefined => /^[a-z0-9-]{1,140}$/.test(key) && file(key).exists ? file(key).uri : undefined;
export const carIconKey = (car: string, app: string, sequence: string) => `car-${car}-${app}-${sequence}`;
export function validIcon(bytes: Uint8Array): boolean {
  const header = fromHex('89504e470d0a1a0a0000000d4948445200000100000001000806000000');
  if (bytes.length < 57 || bytes.length > ICON_MAX || !header.every((b, i) => bytes[i] === b)) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8, seenData = false, ended = false;
  while (at + 12 <= bytes.length) {
    const size = view.getUint32(at);
    if (size > bytes.length - at - 12 || ended) return false;
    const kind = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (at === 8 ? kind !== 'IHDR' : !['IDAT', 'IEND', 'sRGB', 'gAMA', 'pHYs'].includes(kind)) return false;
    let crc = 0xffffffff;
    for (let i = at + 4; i < at + 8 + size; ++i) {
      crc ^= bytes[i]!;
      for (let bit = 0; bit < 8; ++bit) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    if ((crc ^ 0xffffffff) >>> 0 !== view.getUint32(at + 8 + size)) return false;
    if (kind === 'IDAT') seenData = true;
    if (kind === 'IEND') { if (size || !seenData) return false; ended = true; }
    at += size + 12;
  }
  return ended && at === bytes.length;
}
export function keepIcon(key: string, bytes: Uint8Array): string | undefined {
  if (!/^[a-z0-9-]{1,140}$/.test(key) || !validIcon(bytes)) return undefined;
  if (!dir().exists) dir().create({ intermediates: true });
  file(key).write(bytes);
  return file(key).uri;
}
const inFlight = new Map<string, Promise<string | undefined>>();
/** The only remote icon origin is the catalog's own site; bytes must match its full digest. */
export function catalogIcon(art: AppArtwork): Promise<string | undefined> {
  const cached = iconFile(art.sha256);
  if (cached) return Promise.resolve(cached);
  const running = inFlight.get(art.sha256);
  if (running) return running;
  const task = (async () => {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 15000);
    try {
      if (!/^https:\/\/nbtfoundry\.github\.io\/icons\/[a-z0-9_-]+-[0-9a-f]{64}\.png$/.test(art.uri)) return undefined;
      const response = await fetch(art.uri, { signal: abort.signal });
      const length = Number(response.headers.get('content-length'));
      if (!response.ok || length > ICON_MAX) return undefined;
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bodyDigest(bytes) !== art.sha256) return undefined;
      return keepIcon(art.sha256, bytes);
    } catch { return undefined; }
    finally { clearTimeout(timer); inFlight.delete(art.sha256); }
  })();
  inFlight.set(art.sha256, task);
  return task;
}
export function parseArtwork(icon: unknown, digest: unknown): AppArtwork | undefined {
  if (typeof icon !== 'string' || typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)
    || !new RegExp(`^icons/[a-z0-9_-]{1,48}-${digest}\\.png$`).test(icon)) return undefined;
  return { uri: `https://nbtfoundry.github.io/${icon}`, sha256: digest };
}
