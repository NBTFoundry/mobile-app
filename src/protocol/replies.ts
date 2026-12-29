// SPDX-License-Identifier: MPL-2.0
/** Parsers for the car's reply bodies. Every reply is untrusted and bounded. */
import { ProtocolError, isU64 } from './bytes';
import { EVO, PLATFORM_ID } from './platform';
import { isHostPort } from './signing';

export const MAX_REPLY = 4096;

export type CarApp = { id: string; version: string; sequence: string; running: boolean };
export type Setting = { key: string; label: string; value: string; choices: string[] };
/** `staged`: a package of an update batch, checked and kept for the batch's review (PROTOCOL.md,
 * "Update batches"). `full`: a patch the car cannot use; it asks for the full package ("Patch
 * updates"). */
export const STATUS_STATES = ['waiting', 'verified', 'installing', 'installed', 'removed', 'failed',
  'cancelled', 'expired', 'paired', 'key-added', 'key-removed', 'staged', 'full'] as const;
export type StatusState = (typeof STATUS_STATES)[number];
export type Status = { state: StatusState; message: string; usb?: string; car?: { bssid: string; address: string } };
export const WAKE_STATES = ['opening', 'open', 'busy', 'moving', 'off'] as const;
export type WakeState = (typeof WAKE_STATES)[number];

const ID = /^[a-z0-9_-]{1,48}$/;
const VERSION = /^[A-Za-z0-9._-]{1,48}$/;
const KEY = /^[a-z][a-z0-9_]{0,15}$/;
const CHOICE = /^[a-z0-9_-]{1,12}$/;
const LABEL = /^[\x20-\x7b\x7d\x7e]{1,24}$/;
const MESSAGE = /^[\x20-\x7e]{1,256}$/;
const BSSID = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;

const bad = (): never => {
  throw new ProtocolError('bad-reply');
};

/** Splits a reply into LF-terminated lines; the final LF is required. */
function lines(text: string, maxLines: number): string[] {
  if (text.length > MAX_REPLY || !text.endsWith('\n')) bad();
  const out = text.slice(0, -1).split('\n');
  if (out.length > maxLines) bad();
  return out;
}

function counted(text: string, tag: string, max: number): string[] {
  const all = lines(text, max + 1);
  const head = all[0]!.split('\t');
  if (head.length !== 2 || head[0] !== tag || !/^(0|[1-9][0-9]?)$/.test(head[1]!)) bad();
  const count = Number(head[1]);
  if (count > max || all.length !== count + 1) bad();
  return all.slice(1);
}

export function parseApps(text: string): CarApp[] {
  const ids = new Set<string>();
  return counted(text, 'APPS', 64).map(line => {
    const [id, version, sequence, running, ...rest] = line.split('\t');
    if (rest.length || !id || !ID.test(id) || ids.has(id) || !version || !VERSION.test(version)
      || !sequence || !isU64(sequence, true) || (running !== '0' && running !== '1')) bad();
    ids.add(id!);
    return { id: id!, version: version!, sequence: sequence!, running: running === '1' };
  });
}

export function parseSettingLine(line: string): Setting {
  const [key, label, value, list, ...rest] = line.split('|');
  const choices = (list ?? '').split(',');
  if (rest.length || !key || !KEY.test(key) || !label || !LABEL.test(label) || label.trim() !== label
    || choices.length > 6 || choices.some(c => !CHOICE.test(c)) || new Set(choices).size !== choices.length
    || !value || !choices.includes(value)) bad();
  return { key: key!, label: label!, value: value!, choices };
}

export function parseSettings(text: string): Setting[] {
  const settings = counted(text, 'SETTINGS', 12).map(parseSettingLine);
  if (new Set(settings.map(s => s.key)).size !== settings.length) bad();
  return settings;
}

export function parseStatus(text: string): Status {
  const all = lines(text, 2);
  const head = all[0]!.split('\t');
  const state = head[1] as StatusState;
  if (head.length !== 3 || head[0] !== 'STATUS' || !STATUS_STATES.includes(state)
    || !MESSAGE.test(head[2]!)) bad();
  const status: Status = { state, message: head[2]! };
  if (all.length === 2) {
    const usb = /^USB\t(usb:[0-9a-f]{32}:worker)$/.exec(all[1]!);
    if (usb) { if (state !== 'paired') bad(); status.usb = usb[1]; return status; }
    const car = all[1]!.split('\t');
    if (state !== 'paired' || car.length !== 3 || car[0] !== 'CAR' || !BSSID.test(car[1]!)
      || !isHostPort(car[2]!)) bad();
    status.car = { bssid: car[1]!, address: car[2]! };
  }
  return status;
}

export function parsePair(text: string): string {
  const head = lines(text, 1)[0]!.split('\t');
  if (head.length !== 3 || head[0] !== 'PAIR' || head[1] !== 'pending' || !/^[0-9]{6}$/.test(head[2]!)) bad();
  return head[2]!;
}

export function parseWake(text: string): WakeState {
  const head = lines(text, 1)[0]!.split('\t');
  const state = head[1] as WakeState;
  if (head.length !== 2 || head[0] !== 'WAKE' || !WAKE_STATES.includes(state)) bad();
  return state;
}

/** The car's NBT Manager (`GET /v1/manager`): its release, the release formats (`NBTRLS<n>`) an
 * update from the phone can use now, the package formats (`NBTMGR<n>`) it installs, whether it takes
 * patches (`NBTDLT1`) and the head unit it runs on, named only when it is not an NBT Evo
 * (protocol/platform.ts). */
export type CarManager = { version: string; sequence: string; formats: number[]; packages: number[];
  patches?: boolean; platform?: string };

/** The patches this phone sends. */
export const PATCH_FORMAT = 'NBTDLT1';

/** Formats of a kind (`NBTRLS`, `NBTMGR`) among the listed ones. */
const formatsOf = (tokens: string[], kind: string) =>
  tokens.filter(f => f.length === 7 && f.startsWith(kind)).map(f => Number(f.slice(6)));

export function parseManager(text: string): CarManager {
  const head = lines(text, 1)[0]!.split('\t');
  const tokens = (head[3] ?? '').split(',');
  // Formats a later manager adds are left out, not refused. A fifth field names the head unit;
  // an NBT Evo's manager never sends it (phone apps before it refuse the line).
  const platform = head[4];
  if (head.length < 4 || head.length > 5 || head[0] !== 'MANAGER' || !VERSION.test(head[1]!) || !isU64(head[2]!, true)
    || tokens.some(f => !/^[A-Z]{3,8}[1-9]$/.test(f)) || new Set(tokens).size !== tokens.length
    || (platform !== undefined && !PLATFORM_ID.test(platform))) bad();
  const formats = formatsOf(tokens, 'NBTRLS');
  const packages = formatsOf(tokens, 'NBTMGR');
  if (!formats.length) bad();
  // A manager that lists no package format installs NBTMGR1 only.
  return { version: head[1]!, sequence: head[2]!, formats, packages: packages.length ? packages : [1],
    ...(tokens.includes(PATCH_FORMAT) ? { patches: true } : {}),
    ...(platform !== undefined && platform !== EVO ? { platform } : {}) };
}

/** Whether the car's manager reads a file of `format` (`NBTRLS<n>` for its own releases, `NBTMGR<n>`
 * for packages); null: a manager before `GET /v1/manager` (releases up to NBTRLS2, NBTMGR1);
 * undefined (not read) or no format named: left to the car. */
export function managerReads(manager: CarManager | null | undefined, format: string | undefined): boolean {
  if (manager === undefined || format === undefined) return true;
  const n = Number(format.slice(6));
  if (format.length !== 7 || !(n >= 1)) return false;
  if (format.startsWith('NBTRLS')) return manager ? manager.formats.includes(n) : n <= 2;
  if (format.startsWith('NBTMGR')) return manager ? manager.packages.includes(n) : n === 1;
  return false;
}

/** The first NBT Manager release that reads each newer format (see `managerReads`). */
const FIRST_READER = new Map([['NBTMGR2', '0.20.1'], ['NBTRLS4', '0.20.1']]);
/** The NBT Manager version a file of `format` needs; undefined when this phone does not know it. */
export const managerReading = (format: string | undefined): string | undefined =>
  (format === undefined ? undefined : FIRST_READER.get(format));

/** The theme the car's screen shows: its make, or the one chosen in its Settings
 * (PROTOCOL.md, "Manager settings"). */
export const CAR_THEMES = ['bmw', 'mini', 'supra'] as const;
export type CarTheme = (typeof CAR_THEMES)[number];
export const isCarTheme = (value: unknown): value is CarTheme => CAR_THEMES.includes(value as CarTheme);

export function parseTheme(text: string): CarTheme {
  const m = /^THEME\t([a-z]{1,8})\n$/.exec(text);
  if (!m || !isCarTheme(m[1])) bad();
  return m![1] as CarTheme;
}

/** Start with the car: the preference, and whether failed starts paused it (PROTOCOL.md, "Autostart"). */
export type Autostart = { on: boolean; paused: boolean };

export function parseAutostart(text: string): Autostart {
  const m = /^AUTOSTART\t(on|off)\t(ready|blocked)\n$/.exec(text);
  if (!m) bad();
  return { on: m![1] === 'on', paused: m![1] === 'on' && m![2] === 'blocked' };
}

/** A crash report kept on the car (PROTOCOL.md, "Crash reports"): its application (or
 * `manager`), slot, number, the car's local time, version and how it ended. */
export type CarCrash = { app: string; slot: number; report: string; time: string; version: string; ended: string };

export function parseCrashes(text: string): CarCrash[] {
  const seen = new Set<string>();
  return counted(text, 'CRASHES', 16).map(line => {
    const [app, slot, report, time, version, ended, ...rest] = line.split('\t');
    if (rest.length || !app || !ID.test(app) || !slot || !/^[0-4]$/.test(slot) || !report || !isU64(report)
      || time === undefined || !/^[\x20-\x7e]{0,19}$/.test(time) || version === undefined
      || !/^[\x20-\x7e]{0,48}$/.test(version) || ended === undefined || !/^[\x20-\x7e]{0,80}$/.test(ended)
      || seen.has(`${app}/${slot}`)) bad();
    seen.add(`${app}/${slot}`);
    return { app: app!, slot: Number(slot), report: report!, time: time!, version: version!, ended: ended! };
  });
}

/** A developer key the car trusts (PROTOCOL.md, "Developer keys"); `added` in seconds since the epoch. */
export type CarKey = { id: string; name: string; added: number };

export function parseKeys(text: string): CarKey[] {
  const seen = new Set<string>();
  return counted(text, 'KEYS', 8).map(line => {
    const [id, name, added, ...rest] = line.split('\t');
    if (rest.length || !id || !/^[0-9a-f]{64}$/.test(id) || seen.has(id) || !name
      || !/^[\x21-\x7b\x7d\x7e]([\x20-\x7b\x7d\x7e]{0,30}[\x21-\x7b\x7d\x7e])?$/.test(name)
      || !added || !/^[1-9][0-9]{0,11}$/.test(added)) bad();
    seen.add(id!);
    return { id: id!, name: name!, added: Number(added) };
  });
}

export function parseOk(text: string): void {
  if (text !== 'OK\n') bad();
}

/** A fixed error code from an error body, `ERR <code>`; anything else is not shown. */
export function errorCode(text: string): string {
  const m = /^ERR ([a-z0-9-]{1,32})\n$/.exec(text);
  return m ? m[1]! : 'unknown';
}
