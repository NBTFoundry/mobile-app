// SPDX-License-Identifier: MPL-2.0
/** An application's screenshot: fetched from the catalog's site, checked, kept. */
import { createHash } from 'crypto';
import { catalogCover, coverFile, COVER_MAX, parseCover, validCover } from '../src/store/appCovers';

const files = new Map<string, Uint8Array>();
jest.mock('expo-file-system', () => {
  class Directory {
    uri: string;
    constructor(parent: string, name: string) { this.uri = `${parent}/${name}`; }
    get exists() { return true; }
    create() {}
  }
  class File {
    uri: string;
    constructor(parent: { uri: string }, name: string) { this.uri = `${parent.uri}/${name}`; }
    get exists() { return files.has(this.uri); }
    write(bytes: Uint8Array) { files.set(this.uri, bytes); }
  }
  return { Directory, File, Paths: { cache: 'cache' } };
});

/** A file with a WebP's RIFF header and `size` bytes in all. */
function webp(size: number, claimed = size - 8): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([...'RIFF'].map(c => c.charCodeAt(0)), 0);
  new DataView(bytes.buffer).setUint32(4, claimed, true);
  bytes.set([...'WEBP'].map(c => c.charCodeAt(0)), 8);
  return bytes;
}
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const serve = (bytes: Uint8Array, ok = true) => {
  const fetched = jest.fn(async () => ({ ok, headers: { get: () => String(bytes.length) },
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) }));
  globalThis.fetch = fetched as unknown as typeof fetch;
  return fetched;
};

beforeEach(() => files.clear());

it('takes a WebP of a bounded size whose header gives its own length', () => {
  expect(validCover(webp(64))).toBe(true);
  expect(validCover(webp(64, 60))).toBe(false);
  expect(validCover(webp(COVER_MAX + 1))).toBe(false);
  expect(validCover(new Uint8Array(64))).toBe(false);
  expect(validCover(webp(64).subarray(0, 12))).toBe(false);
});

it('fetches a screenshot once, from the catalog\'s site only, and keeps it', async () => {
  const picture = webp(128);
  const cover = parseCover('screens/doom.webp', digest(picture))!;
  expect(coverFile(cover)).toBeUndefined();
  const fetched = serve(picture);
  expect(await catalogCover(cover)).toBe(`cache/app-covers/${cover.sha256}.webp`);
  expect(fetched).toHaveBeenCalledWith('https://nbtfoundry.github.io/screens/doom.webp', expect.anything());
  expect(coverFile(cover)).toBe(`cache/app-covers/${cover.sha256}.webp`);
  expect(await catalogCover(cover)).toBe(`cache/app-covers/${cover.sha256}.webp`);
  expect(fetched).toHaveBeenCalledTimes(1);
  // Another address is never asked.
  const elsewhere = serve(picture);
  expect(await catalogCover({ uri: 'https://evil.test/screens/doom.webp', sha256: 'd'.repeat(64) })).toBeUndefined();
  expect(elsewhere).not.toHaveBeenCalled();
});

it('keeps nothing that does not match the catalog\'s digest, is not a WebP or was refused', async () => {
  const picture = webp(128);
  serve(picture);
  expect(await catalogCover(parseCover('screens/doom.webp', 'e'.repeat(64))!)).toBeUndefined();
  const other = new Uint8Array(128).fill(7);
  serve(other);
  expect(await catalogCover(parseCover('screens/doom.webp', digest(other))!)).toBeUndefined();
  serve(picture, false);
  expect(await catalogCover(parseCover('screens/doom.webp', digest(picture))!)).toBeUndefined();
  expect(files.size).toBe(0);
});
