// SPDX-License-Identifier: MPL-2.0
/** Paired cars, one SecureStore entry each, plus an index. Stored data is checked when read. */
import * as SecureStore from 'expo-secure-store';
import { isCarTheme, PATCH_FORMAT, parseApps, parseManager, type CarApp, type CarManager, type CarTheme } from '../protocol/replies';
import { isHostPort } from '../protocol/signing';
import type { Protection } from '../../modules/device-key';
import { CarLink } from '../../modules/car-link';

export type WifiConnection = { connection?: 'wifi'; ssid: string; passphrase: string;
  bssid?: string; address: string; desk?: string; usbId?: never };
export type UsbConnection = { connection: 'usb'; usbId: string; ssid?: never; passphrase?: never;
  bssid?: never; address?: never; desk?: never };
export type CarConnection = WifiConnection | UsbConnection;
export type CarRecord = CarConnection & {
  alternate?: CarConnection;
  id: string;
  name: string;
  keyAlias: string;
  keyId: string;
  protection: Protection;
  apps?: CarApp[];
  appsSeenAt?: number;
  /** Read with the apps; null: its manager predates `GET /v1/manager` (reads releases up to NBTRLS2). */
  manager?: CarManager | null;
  /** Read with the apps: the theme its screen shows; unset from a manager without `GET /v1/theme` (BMW's). */
  theme?: CarTheme;
  /** What the phone read last of the car's health, for the Car tab (see `checkHealth`). */
  health?: CarHealth;
};

/** `selfTest`: the car's last run, by its clock, and its counts; `crashes`: how many reports
 * the car held when they were read. */
export type CarHealth = {
  selfTest?: { time: number; passed: number; failed: number; skipped: number };
  crashes?: { count: number; seenAt: number };
};

type Index = { ids: string[]; selected?: string };

const INDEX = 'cars.index';
const entry = (id: string) => `car.${id}`;
const ID = /^[0-9a-f]{16}$/;

const count = (value: unknown, max = 1000): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
const when = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/** Stored health, part by part: one that is off is dropped. */
export function checkHealth(raw: unknown): CarHealth | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { selfTest: t, crashes: c } = raw as { selfTest?: Record<string, unknown>; crashes?: Record<string, unknown> };
  const health: CarHealth = {};
  if (t && typeof t === 'object' && when(t.time) && count(t.passed) && count(t.failed) && count(t.skipped)) {
    health.selfTest = { time: t.time, passed: t.passed, failed: t.failed, skipped: t.skipped };
  }
  if (c && typeof c === 'object' && count(c.count) && when(c.seenAt)) health.crashes = { count: c.count, seenAt: c.seenAt };
  return health.selfTest || health.crashes ? health : undefined;
}

function str(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined;
}

/** Rebuilds a record from stored JSON, or returns undefined when anything is off. */
export function checkRecord(raw: unknown): CarRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const id = str(r.id, 16), name = str(r.name, 40), ssid = str(r.ssid, 32), passphrase = str(r.passphrase, 63);
  const bssid = str(r.bssid, 17), address = str(r.address, 21), keyAlias = str(r.keyAlias, 20), keyId = str(r.keyId, 64);
  const protection = r.protection;
  if (!id || !ID.test(id) || !name || keyAlias !== `car-${id}` || !keyId || !/^[0-9a-f]{64}$/.test(keyId)
    || (protection !== 'strongbox' && protection !== 'tee' && protection !== 'software')) return undefined;
  const common: Pick<CarRecord, 'id' | 'name' | 'keyAlias' | 'keyId' | 'protection'> = { id, name, keyAlias, keyId, protection };
  let record: CarRecord;
  if (r.connection === 'usb') {
    if (typeof r.usbId !== 'string' || !/^[0-9a-f]{32}$/.test(r.usbId)
      || ['ssid', 'passphrase', 'bssid', 'address', 'desk'].some(k => r[k] !== undefined)) return undefined;
    record = { ...common, connection: 'usb', usbId: r.usbId };
  } else {
    if (r.connection !== undefined && r.connection !== 'wifi' || ssid === undefined || passphrase === undefined
      || (r.bssid !== undefined && !bssid) || !address || !isHostPort(address) || r.usbId !== undefined) return undefined;
    record = { ...common, connection: 'wifi', ssid, passphrase, ...(bssid ? { bssid } : {}), address };
    const desk = str(r.desk, 15);
    if (desk) record.desk = desk;
  }
  if (r.alternate && typeof r.alternate === 'object') {
    const other = r.alternate as Record<string, unknown>;
    const parsed = checkRecord({ ...other, ...common, alternate: undefined });
    if (parsed && (parsed.connection === 'usb') !== (record.connection === 'usb')) {
      record.alternate = connectionOf(parsed);
    }
  }
  if (Array.isArray(r.apps) && typeof r.appsSeenAt === 'number') {
    try {
      const apps = r.apps as CarApp[];
      record.apps = parseApps(`APPS\t${apps.length}\n` + apps.map(a =>
        `${a.id}\t${a.version}\t${a.sequence}\t${a.running ? 1 : 0}\n`).join(''));
      record.appsSeenAt = r.appsSeenAt;
    } catch {
      // Drop an unreadable list; the next session refreshes it.
    }
  }
  if (r.manager === null) record.manager = null;
  else if (r.manager && typeof r.manager === 'object') {
    try {
      const m = r.manager as Omit<CarManager, 'packages'> & { packages?: number[] };
      // Records from before package formats: NBTMGR1 only, until read again.
      const tokens = [...m.formats.map(f => `NBTRLS${f}`), ...(m.packages ?? [1]).map(f => `NBTMGR${f}`),
        ...(m.patches === true ? [PATCH_FORMAT] : [])];
      const unit = typeof m.platform === 'string' ? `\t${m.platform}` : '';
      record.manager = parseManager(`MANAGER\t${m.version}\t${m.sequence}\t${tokens.join(',')}${unit}\n`);
    } catch {
      // Read again with the apps.
    }
  }
  if (isCarTheme(r.theme)) record.theme = r.theme;
  const health = checkHealth(r.health);
  if (health) record.health = health;
  return record;
}

async function readIndex(): Promise<Index> {
  try {
    const raw = JSON.parse((await SecureStore.getItemAsync(INDEX)) ?? '{}') as Partial<Index>;
    const ids = Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === 'string' && ID.test(x)) : [];
    const selected = typeof raw.selected === 'string' && ids.includes(raw.selected) ? raw.selected : undefined;
    return { ids: [...new Set(ids)], selected };
  } catch {
    return { ids: [] };
  }
}

/** This device only, unlocked: no backup or other phone gets it (also store/homeAssistant.ts). */
export const storeOptions = (): SecureStore.SecureStoreOptions | undefined =>
  SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY !== undefined
    ? { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
    : undefined;
const putItem = (key: string, value: string) => SecureStore.setItemAsync(key, value, storeOptions());
const writeIndex = (index: Index) => putItem(INDEX, JSON.stringify(index));

export async function loadCars(): Promise<{ cars: CarRecord[]; selected?: string }> {
  const index = await readIndex();
  const cars: CarRecord[] = [];
  for (const id of index.ids) {
    try {
      const record = checkRecord(JSON.parse((await SecureStore.getItemAsync(entry(id))) ?? 'null'));
      if (record) cars.push(record);
    } catch {
      // Skip an unreadable entry; it can be paired again.
    }
  }
  const selected = cars.some(c => c.id === index.selected) ? index.selected : cars[0]?.id;
  return { cars, selected };
}

let writes: Promise<unknown> = Promise.resolve();
function mutate<T>(run: () => Promise<T>): Promise<T> {
  const next = writes.then(run, run);
  writes = next.catch(() => undefined);
  return next;
}

export function saveCar(car: CarRecord, select = false): Promise<void> {
  return mutate(async () => {
    await putItem(entry(car.id), JSON.stringify(car));
    const index = await readIndex();
    if (!index.ids.includes(car.id)) index.ids.push(car.id);
    if (select) index.selected = car.id;
    await writeIndex(index);
  });
}

export function selectCar(id: string): Promise<void> {
  return mutate(async () => {
    const index = await readIndex();
    if (index.ids.includes(id)) await writeIndex({ ...index, selected: id });
  });
}

export function forgetCar(id: string): Promise<void> {
  return mutate(async () => {
    const index = await readIndex();
    await writeIndex({ ids: index.ids.filter(x => x !== id),
      selected: index.selected === id ? undefined : index.selected });
    await SecureStore.deleteItemAsync(entry(id));
  });
}

/** Rewrites existing entries with current storage options (e.g. device-only Keychain on iOS). */
export function tightenCarStorage(): Promise<void> {
  return mutate(async () => {
    const rawIndex = await SecureStore.getItemAsync(INDEX);
    if (rawIndex !== null) await putItem(INDEX, rawIndex);
    const index = await readIndex();
    for (const id of index.ids) {
      const raw = await SecureStore.getItemAsync(entry(id));
      if (raw !== null) await putItem(entry(id), raw);
    }
  });
}

/** Removes every paired car and the index, returning any car ids that were listed. */
export function clearAllCars(): Promise<string[]> {
  return mutate(async () => {
    const index = await readIndex();
    for (const id of index.ids) {
      await SecureStore.deleteItemAsync(entry(id));
    }
    await SecureStore.deleteItemAsync(INDEX);
    return index.ids;
  });
}

/** 16 hex digits from the platform's SecureRandom. */
export function newCarId(): string {
  return CarLink.randomHex(8);
}

/** Merge delayed results into the latest record, never recreating a forgotten car. */
function patchCar(id: string, patch: Partial<Pick<CarRecord, 'name' | 'apps' | 'appsSeenAt' | 'manager' | 'theme'>>
  | ((current: CarRecord) => Partial<CarRecord>)): Promise<CarRecord | undefined> {
  return mutate(async () => {
    const { cars } = await loadCars();
    const current = cars.find(car => car.id === id);
    if (!current) return undefined;
    const updated = { ...current, ...(typeof patch === 'function' ? patch(current) : patch) };
    await putItem(entry(id), JSON.stringify(updated));
    return updated;
  });
}
export const renameCar = (id: string, name: string) => patchCar(id, { name });
/** `manager` or `theme` undefined: not read this time, the stored one stays. */
export const rememberApps = (id: string, apps: CarApp[], manager?: CarManager | null, theme?: CarTheme) =>
  patchCar(id, { apps, appsSeenAt: Date.now(), ...(manager !== undefined ? { manager } : {}), ...(theme ? { theme } : {}) });
/** Keeps one part of the car's health as just read; the other stays. */
export const rememberHealth = (id: string, part: CarHealth) =>
  patchCar(id, current => ({ health: { ...current.health, ...part } }));

/** Only the connection fields, so a saved alternate never captures stale car data. */
export function connectionOf(car: CarConnection): CarConnection {
  return car.connection === 'usb' ? { connection: 'usb', usbId: car.usbId }
    : { connection: 'wifi', ssid: car.ssid, passphrase: car.passphrase, address: car.address,
      ...(car.bssid ? { bssid: car.bssid } : {}), ...(car.desk ? { desk: car.desk } : {}) };
}
export function savedConnection(car: CarRecord, method: 'wifi' | 'usb'): CarConnection | undefined {
  return (car.connection === 'usb' ? 'usb' : 'wifi') === method ? connectionOf(car)
    : car.alternate?.connection === method ? car.alternate : undefined;
}
/** Commit a verified transport against the latest record; a forgotten car stays forgotten. */
export function rememberConnection(id: string, keyId: string, connection: CarConnection): Promise<CarRecord | undefined> {
  return mutate(async () => {
    const current = (await loadCars()).cars.find(car => car.id === id && car.keyId === keyId);
    if (!current) return undefined;
    const record = checkRecord(usingConnection(current, connection));
    if (!record) throw new Error('Invalid car connection');
    await putItem(entry(id), JSON.stringify(record));
    return record;
  });
}

export function usingConnection(current: CarRecord, connection: CarConnection): CarRecord {
    const previous = connectionOf(current);
    const common = { id: current.id, name: current.name, keyAlias: current.keyAlias, keyId: current.keyId,
      protection: current.protection, apps: current.apps, appsSeenAt: current.appsSeenAt,
      manager: current.manager, theme: current.theme, health: current.health };
    const changed = (previous.connection === 'usb') !== (connection.connection === 'usb');
    return { ...common, ...connection, alternate: changed ? previous : current.alternate };
}
