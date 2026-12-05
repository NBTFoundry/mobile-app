// SPDX-License-Identifier: MPL-2.0
/** Optional, unverified presentation from a local package. Never used to approve an install. */
import { Decompress } from 'fzstd';
import { fromHex } from './bytes';
import { keepIcon, ICON_MAX } from '../store/appIcons';
type Read = (offset: number, length: number) => Promise<Uint8Array>;
const ascii = (bytes: Uint8Array) => Array.from(bytes, b => String.fromCharCode(b)).join('');
/** Check before fzstd allocates its history buffer. Reject skippable/concatenated frames. */
export function iconWindow(bytes: Uint8Array): boolean {
  if (bytes.length < 18 || bytes[0] !== 0x28 || bytes[1] !== 0xb5 || bytes[2] !== 0x2f || bytes[3] !== 0xfd) return false;
  const descriptor = bytes[4]!;
  if (descriptor & 0x18 || descriptor & 3) return false;
  const single = !!(descriptor & 32);
  if (!single) {
    const w = bytes[5]!;
    const base = 2 ** (10 + (w >> 3));
    return base + base / 8 * (w & 7) <= 8 * 1024 * 1024;
  }
  const code = descriptor >> 6;
  const sizeBytes = [1, 2, 4, 8][code]!;
  let size = 0;
  for (let i = 0; i < sizeBytes; ++i) size += bytes[5 + i]! * 2 ** (i * 8);
  if (code === 1) size += 256;
  return Number.isSafeInteger(size) && size > 0 && size <= 8 * 1024 * 1024;
}
class IconTar {
  private block = new Uint8Array(512);
  private used = 0;
  private left = 0;
  private padding = 0;
  private selected = false;
  private isName = false;
  private nameBytes?: Uint8Array;
  name?: string;
  private at = 0;
  icon?: Uint8Array;
  ended = false;
  take(chunk: Uint8Array): void {
    let at = 0;
    while (at < chunk.length && !this.ended) {
      if (this.left) {
        const n = Math.min(this.left, chunk.length - at);
        if (this.selected) this.icon!.set(chunk.subarray(at, at + n), this.at);
        if (this.isName) this.nameBytes!.set(chunk.subarray(at, at + n), this.at);
        this.at += n; this.left -= n; at += n;
        if (!this.left && this.isName) {
          const name = ascii(this.nameBytes!).replace(/\n$/, '');
          if (/^[\x20-\x7e]{1,64}$/.test(name) && name.trim() === name) this.name = name;
        }
        if (!this.left && this.icon && this.name) this.ended = true;
      } else if (this.padding) {
        const n = Math.min(this.padding, chunk.length - at);
        this.padding -= n; at += n;
      } else {
        const n = Math.min(512 - this.used, chunk.length - at);
        this.block.set(chunk.subarray(at, at + n), this.used);
        this.used += n; at += n;
        if (this.used !== 512) continue;
        this.used = 0;
        if (this.block.every(b => b === 0)) { this.ended = true; continue; }
        if (ascii(this.block.subarray(257, 265)) !== 'ustar\0' + '00') throw new Error('tar');
        const octal = (from: number, count: number) => {
          const s = ascii(this.block.subarray(from, from + count)).replace(/\0.*$/, '').trim();
          if (!/^[0-7]{1,11}$/.test(s)) throw new Error('tar');
          return parseInt(s, 8);
        };
        const sum = this.block.reduce((s, b, i) => s + (i >= 148 && i < 156 ? 32 : b), 0);
        if (sum !== octal(148, 8)) throw new Error('tar');
        const name = ascii(this.block.subarray(0, 100)).replace(/\0.*$/, '');
        const prefix = ascii(this.block.subarray(345, 500)).replace(/\0.*$/, '');
        const path = prefix ? `${prefix}/${name}` : name;
        const size = octal(124, 12);
        const type = this.block[156];
        if (type !== 0 && type !== 48 && type !== 53 || size > 256 * 1024 * 1024) throw new Error('tar');
        this.selected = path === 'nbt/icon.png';
        this.isName = path === 'nbt/name.txt';
        if (this.isName) {
          if (type === 53 || size < 1 || size > 65 || this.nameBytes) throw new Error('name');
          this.nameBytes = new Uint8Array(size);
        }
        if (!this.selected && !this.isName && (this.icon || this.name)) { this.ended = true; return; }
        if (this.selected) {
          if (type === 53 || size < 57 || size > ICON_MAX || this.icon) throw new Error('icon');
          this.icon = new Uint8Array(size);
        }
        this.left = size; this.padding = (512 - size % 512) % 512; this.at = 0;
      }
    }
  }
}
/** Limit compressed input, decoded output, history and file reads independently. */
export async function extractPackageIcon(head: Uint8Array, size: number, sha256: string, read: Read): Promise<{ icon?: string; name?: string } | undefined> {
  try {
    if (ascii(head.subarray(0, 8)) !== 'NBTMGR2\n') return undefined;
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const manifestSize = view.getUint32(8), signatureSize = view.getUint32(12);
    if (manifestSize > 2048 || signatureSize !== 384 || head.length < 24 + manifestSize) return undefined;
    const manifest = ascii(head.subarray(24, 24 + manifestSize));
    const fields = new Map<string, string>();
    for (const line of manifest.trimEnd().split('\n')) {
      const split = line.indexOf('=');
      const key = line.slice(0, split);
      if (['executable_stored', 'assets_size'].includes(key) && fields.has(key)) return undefined;
      fields.set(key, line.slice(split + 1));
    }
    const value = (key: string) => {
      const raw = fields.get(key) ?? '';
      if (!/^[1-9][0-9]{0,8}$/.test(raw)) throw new Error('size');
      return Number(raw);
    };
    const stored = value('executable_stored'), decoded = value('assets_size');
    if (decoded > 256 * 1024 * 1024 || stored > 64 * 1024 * 1024) return undefined;
    const start = 24 + manifestSize + signatureSize + stored;
    if (size - start < 18) return undefined;
    const prefix = await read(start, 18);
    if (!iconWindow(prefix)) return undefined;
    const descriptor = prefix[4]!;
    const code = descriptor >> 6;
    const single = !!(descriptor & 32);
    const headerSize = 5 + (single ? 0 : 1) + (code ? 2 ** code : single ? 1 : 0);
    const tar = new IconTar();
    let total = 0;
    const stream = new Decompress(chunk => {
      total += chunk.length;
      if (total > Math.min(decoded, 2 * 1024 * 1024)) throw new Error('limit');
      tar.take(chunk);
    });
    stream.push(prefix.subarray(0, headerSize));
    let offset = start + headerSize;
    let last = false;
    // Feed exactly one checked frame. A second frame must never allocate an unchecked window.
    while (!tar.ended && !last && offset + 3 <= size && offset - start < 2 * 1024 * 1024) {
      const block = await read(offset, 3);
      const bits = block[0]! + block[1]! * 256 + block[2]! * 65536;
      last = !!(bits & 1);
      const type = (bits >> 1) & 3;
      const count = bits >> 3;
      if (type === 3 || count > 128 * 1024) return undefined;
      const storedSize = type === 1 ? 1 : count;
      if (storedSize > size - offset - 3) return undefined;
      stream.push(block);
      offset += 3;
      let left = storedSize;
      while (left && !tar.ended) {
        const bytes = await read(offset, Math.min(65536, left));
        stream.push(bytes);
        offset += bytes.length;
        left -= bytes.length;
      }
      if (last && !tar.ended) {
        if (descriptor & 4) {
          if (offset + 4 > size) return undefined;
          stream.push(await read(offset, 4), true);
        } else stream.push(new Uint8Array(), true);
      }
    }
    return tar.ended ? { icon: tar.icon ? keepIcon(sha256, tar.icon) : undefined, name: tar.name } : undefined;
  } catch { return undefined; }
}
export const rangeBytes = (hex: string) => fromHex(hex);
