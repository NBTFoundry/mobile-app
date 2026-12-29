// SPDX-License-Identifier: MPL-2.0
/** The phone's own check of a patch (`.nbtd`, the manager's PROTOCOL.md "Patch updates"): the
 * version it gives and where the new package's own header is. The car verifies the signature and
 * that the patch fits what it has installed. */
import { ProtocolError, fromAscii, isHex } from './bytes';

const HEADER = 16;
const MANIFEST_MAX = 2048;
const SIGNATURE = 384;
const ORDER = ['app', 'version', 'base_size', 'base_sha256', 'size', 'sha256', 'head_size', 'segments_size', 'assets',
  'assets_tree', 'stored_size', 'stored_sha256'];

export type PatchInfo = {
  app: string;
  version: string;
  /** Of the whole release, compressed: for any installed version (NBT Manager only). */
  whole: boolean;
  /** What it gives: an application's executable, or NBT Manager's whole release. */
  size: number;
  sha256: string;
  /** Where the new package's header, manifest and signature are in the patch (none for NBT Manager's). */
  headAt: number;
  headSize: number;
};

const bad = (): never => {
  throw new ProtocolError('bad-package');
};

export function parsePatchHead(head: Uint8Array, fileSize: number): PatchInfo {
  if (head.length < HEADER || fromAscii(head.subarray(0, 8)) !== 'NBTDLT1\n') bad();
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const manifestSize = view.getUint32(8);
  if (!manifestSize || manifestSize > MANIFEST_MAX || view.getUint32(12) !== SIGNATURE
    || head.length < HEADER + manifestSize) bad();
  const text = fromAscii(head.subarray(HEADER, HEADER + manifestSize));
  if (!text.endsWith('\n')) bad();
  const lines = text.slice(0, -1).split('\n');
  const values = new Map<string, string>();
  for (const name of ORDER) {
    if (name === 'assets_tree' && values.get('assets') !== 'kept') continue;
    const line = lines.shift() ?? '';
    if (!line.startsWith(`${name}=`)) bad();
    values.set(name, line.slice(name.length + 1));
  }
  const number = (name: string) => (/^(0|[1-9][0-9]{0,8})$/.test(values.get(name)!) ? Number(values.get(name)) : bad());
  const app = values.get('app')!, version = values.get('version')!, sha256 = values.get('sha256')!;
  const whole = number('base_size') === 0;
  const headSize = number('head_size');
  const headAt = HEADER + manifestSize + SIGNATURE;
  if (lines.length || !/^[a-z0-9_-]{1,48}$/.test(app) || !/^[A-Za-z0-9._-]{1,48}$/.test(version) || !isHex(sha256, 32)
    || !['none', 'kept', 'full'].includes(values.get('assets')!) || (app === 'manager') !== (headSize === 0)
    || (whole && app !== 'manager') || fileSize !== headAt + number('stored_size')) bad();
  return { app, version, whole, size: number('size'), sha256, headAt, headSize };
}
