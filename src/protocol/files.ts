// SPDX-License-Identifier: MPL-2.0
/**
 * An application's files on the car: bridge 1.5 `files` (manager docs/files-bridge.md). The car
 * stores and deletes them with no prompt there; the phone asks before a delete.
 */
import { ProtocolError, isHex, isU64, utf8 } from './bytes';
import { MAX_REPLY, parseOk } from './replies';
import type { CarSession, Stop } from './session';

/** The most a phone may send; larger files come from a USB stick on the car. */
export const PHONE_FILE_MAX = 1024 * 1024 * 1024;
/** What a native build without `filesAnySize` reads. */
export const OLD_PHONE_FILE_MAX = 64 * 1024 * 1024;

/** The most this phone sends: the app's limit, or the older native reader's. */
export function phoneFileMax(anySize: boolean | undefined): number {
  return anySize ? PHONE_FILE_MAX : OLD_PHONE_FILE_MAX;
}
export const FILE_NAME_MAX = 96;
const MAX_FILES = 512;
const PAGE = 20;

export type CarFile = { name: string; size: number };
/** Sizes are bytes; `free` is what the car's disk can still take. */
export type FileListing = {
  count: number; used: number; quota: number; largest: number; free: number;
  extensions: string[]; files: CarFile[];
};
export type LocalFile = { uri: string; size: number; sha256: string };

const bad = (): never => {
  throw new ProtocolError('bad-reply');
};

const FORBIDDEN = '/\\:*?"<>|';
/** A character a stored name may hold: printable ASCII but the forbidden, or one from U+00A0 on. */
const allowed = (c: string) => {
  const p = c.codePointAt(0)!;
  return p < 0x80 ? p >= 32 && p <= 126 && !FORBIDDEN.includes(c) : p >= 0xa0 && (p < 0xd800 || p > 0xdfff);
};
/** UTF-8 bytes of a name made of allowed characters. */
const byteLength = (text: string) => [...text].reduce((n, c) => {
  const p = c.codePointAt(0)!;
  return n + (p < 0x80 ? 1 : p < 0x800 ? 2 : p < 0x10000 ? 3 : 4);
}, 0);
/** Byte order of the UTF-8 forms, as the car sorts. */
const byteOrder = (a: string, b: string) => {
  const x = utf8(a), y = utf8(b);
  for (let i = 0; i < x.length && i < y.length; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return x.length - y.length;
};

/**
 * A name the car stores: 1-96 bytes of printable ASCII without / \ : * ? " < > | and UTF-8
 * characters from U+00A0 on (manager dev130), neither starting nor ending with a dot or a space,
 * with an extension after its last dot.
 */
export function isFileName(name: string): boolean {
  if (!name || ![...name].every(allowed)) return false;
  if (byteLength(name) > FILE_NAME_MAX || /^[. ]|[. ]$/.test(name)) return false;
  const dot = name.lastIndexOf('.');
  return dot > 0 && dot < name.length - 1;
}

/** A listing's entry: a file, or a game folder as `<folder>/` (manager dev123, `|folders=`). */
export function isListedName(name: string): boolean {
  if (isFileName(name)) return true;
  const folder = name.endsWith('/') ? name.slice(0, -1) : '';
  return folder.length >= 1 && [...folder].every(allowed) && byteLength(folder) <= FILE_NAME_MAX - 1
    && !/^[. ]|[. ]$/.test(folder);
}

/** A game folder's entry: deleted whole. */
export const isFolderEntry = (name: string) => name.endsWith('/');

/** The extension the car checks: after the last dot, in any case. */
export const extensionOf = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();

/**
 * The name a picked file is stored under, as the car names files from a USB stick: characters it
 * allows are kept, each byte of any other becomes `_`, dots and spaces go from both ends, and a
 * long name is cut before its extension, between characters. Undefined when no name with an
 * extension is left.
 */
export function storedName(picked: string): string | undefined {
  let clean = '';
  for (const c of picked) {
    const point = c.codePointAt(0)!;
    clean += allowed(c) ? c : '_'.repeat(point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4);
  }
  clean = clean.replace(/^[. ]+/, '').replace(/[. ]+$/, '');
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return undefined;
  if (byteLength(clean) > FILE_NAME_MAX) {
    const extension = clean.slice(dot);
    if (byteLength(extension) >= FILE_NAME_MAX) return undefined;
    let start = '';
    for (const c of clean.slice(0, dot)) {
      if (byteLength(start + c) > FILE_NAME_MAX - byteLength(extension)) break;
      start += c;
    }
    clean = start + extension;
  }
  return isFileName(clean) ? clean : undefined;
}

const bytes = (text: string | undefined): number => {
  if (text === undefined || !isU64(text, true)) bad();
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : bad();
};

/** One page of `/v1/files/list`: the folder's usage and up to 20 files named after `after`. */
export function parseFiles(text: string, after: string): FileListing & { more: boolean } {
  if (text.length > MAX_REPLY || !text.endsWith('\n')) bad();
  const all = text.slice(0, -1).split('\n');
  const head = all[0]!.split('\t');
  if (all.length > PAGE + 1 || head.length !== 8 || head[0] !== 'FILES' || !/^[01]$/.test(head[6]!)) bad();
  const extensions = head[7]!.split(',');
  if (extensions.length > 16 || extensions.some(e => !/^[a-z0-9]{1,8}$/.test(e))
    || new Set(extensions).size !== extensions.length) bad();
  let previous = after;
  const files = all.slice(1).map(line => {
    const [name, size, ...rest] = line.split('\t');
    // In byte order, after the last name the phone has.
    if (rest.length || !name || !isListedName(name) || byteOrder(name, previous) <= 0) bad();
    previous = name!;
    return { name: name!, size: bytes(size) };
  });
  const more = head[6] === '1';
  const listing = { count: bytes(head[1]), used: bytes(head[2]), quota: bytes(head[3]), largest: bytes(head[4]),
    free: bytes(head[5]), more, extensions, files };
  if (listing.count > MAX_FILES || (more && files.length !== PAGE)) bad();
  return listing;
}

/** Every file of an application, read a page at a time. */
export async function listFiles(session: CarSession, app: string): Promise<FileListing> {
  const files: CarFile[] = [];
  let after = '';
  for (let page = 0; page <= MAX_FILES / PAGE; page++) {
    const reply = parseFiles((await session.ok('/v1/files/list', { kind: 'text', text: `${app}\t${after}\n` })).body, after);
    files.push(...reply.files);
    if (!reply.more) {
      const { count, used, quota, largest, free, extensions } = reply;
      return { count, used, quota, largest, free, extensions, files };
    }
    after = files[files.length - 1]!.name;
  }
  return bad();
}

/** Announces a file, then sends its bytes, which must be the ones announced. */
export async function sendFile(session: CarSession, app: string, name: string, file: LocalFile,
  onProgress: (sent: number, total: number) => void, stop?: Stop): Promise<void> {
  if (!isFileName(name) || !isHex(file.sha256, 32) || !Number.isSafeInteger(file.size) || file.size <= 0
    || file.size > PHONE_FILE_MAX) {
    throw new ProtocolError('bad-request');
  }
  const announce = `${app}\t${name}\t${file.size}\t${file.sha256}\n`;
  parseOk((await session.ok('/v1/files/put', { kind: 'text', text: announce })).body);
  parseOk((await session.ok('/v1/files/data', { kind: 'file', ...file }, onProgress, stop)).body);
}

/** Deletes a file, or a whole game folder (`<folder>/`), at once. */
export async function removeFile(session: CarSession, app: string, name: string): Promise<void> {
  if (!isListedName(name)) throw new ProtocolError('bad-request');
  parseOk((await session.ok('/v1/files/remove', { kind: 'text', text: `${app}\t${name}\n` })).body);
}

/** How far the car is in an archive, from its waiting message ("Unpacking the archive: 45%"). */
export function unpackedFraction(message: string): number | undefined {
  const percent = /: (\d{1,3})%$/.exec(message);
  return percent && Number(percent[1]) <= 100 ? Number(percent[1]) / 100 : undefined;
}
