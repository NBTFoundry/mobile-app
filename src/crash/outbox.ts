// SPDX-License-Identifier: MPL-2.0
/** Bounded payload index; pacing survives separately when this index is lost. */
import { Directory, File, Paths } from 'expo-file-system';
import { isHex, toHex } from '../protocol/bytes';
import { sha256 } from '../protocol/sha256';
import { CRASH_RULES, encodeUtf8, utf8ByteLength, validateReport } from './report';
import { plainInt, ensureDirectory, serialized, writeJSON } from './disk';
import { readBudget, pauseUploads, remainingToday } from './budget';
export { DAILY_UPLOAD_CAP, PAUSE_410_MS, utcDay, remainingToday } from './budget';

export const OUTBOX_MAX_FILES = 20;
export const OUTBOX_MAX_BYTES = 1024 * 1024;
export const OUTBOX_MAX_AGE_MS = 14 * 86_400_000;
export type OutboxItem = {
  sha256: string; app: string; size: number; createdAt: number;
  attempts: number; nextAttemptAt: number; test?: boolean;
};
export type OutboxState = {
  items: OutboxItem[]; seen: Record<string, string[]>;
  sentDay: string; sentCount: number; pausedUntil: number;
  /** Random key behind the phone's car tags (`phoneCarTag`); cleared with the outbox when reports are turned off. */
  tagKey?: string;
};

const outboxDir = () => new Directory(Paths.document, 'crash-outbox');
const stateFile = () => new File(outboxDir(), 'state.json');
export const reportFile = (hash: string) => new File(outboxDir(), `${hash}.txt`);
const hashText = (text: string) => toHex(sha256(encodeUtf8(text)));
const discard = (hash: string) => { const file = reportFile(hash); if (file.exists) file.delete(); };

async function writeState(state: OutboxState): Promise<void> {
  ensureDirectory(outboxDir());
  await writeJSON(stateFile(), { ...state, revision: 2 });
}

function seenKeys(raw: unknown): Record<string, string[]> {
  const seen: Record<string, string[]> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [carId, keys] of Object.entries(raw).slice(-64)) {
      if (!/^[0-9a-f]{16}$/.test(carId) || !Array.isArray(keys)) continue;
      seen[carId] = keys.filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 120).slice(-200);
    }
  }
  return seen;
}

async function validItem(value: unknown, now: number): Promise<OutboxItem | undefined> {
  if (!value || typeof value !== 'object') return;
  const e = value as Record<string, unknown>;
  if (typeof e.sha256 !== 'string' || !isHex(e.sha256, 32)
    || typeof e.app !== 'string' || !/^[a-z0-9_-]{1,48}$/.test(e.app)
    || !plainInt(e.createdAt) || e.createdAt > now || e.createdAt < now - OUTBOX_MAX_AGE_MS
    || !plainInt(e.attempts) || !plainInt(e.nextAttemptAt)) return;
  const file = reportFile(e.sha256);
  if (!file.exists || file.size <= 0 || file.size > CRASH_RULES.maxBytes) return;
  const text = await file.text();
  const check = validateReport(text, { requireScrubbed: true, testMode: e.test === true });
  if (!check.ok || check.app !== e.app || hashText(text) !== e.sha256) return;
  return { sha256: e.sha256, app: e.app, size: utf8ByteLength(text), createdAt: e.createdAt,
    attempts: e.attempts, nextAttemptAt: e.nextAttemptAt, ...(e.test === true ? { test: true } : {}) };
}

/** Remove every unverifiable file before trusting recovered bounds. */
async function readState(now: number): Promise<OutboxState> {
  ensureDirectory(outboxDir());
  let raw: Record<string, unknown> = {};
  try {
    const file = stateFile();
    if (file.exists && file.size <= 65_536) {
      const value: unknown = JSON.parse(await file.text());
      if (value && typeof value === 'object' && !Array.isArray(value)) raw = value as Record<string, unknown>;
    }
  } catch { /* Untrusted metadata: payloads below are removed. */ }
  const budget = await readBudget(now, raw);
  const items: OutboxItem[] = [];
  let total = 0;
  if (raw.revision === 2 && Array.isArray(raw.items)) {
    for (const entry of raw.items.slice(-OUTBOX_MAX_FILES)) {
      const item = await validItem(entry, now);
      if (!item || items.some(i => i.sha256 === item.sha256) || total + item.size > OUTBOX_MAX_BYTES) continue;
      items.push(item); total += item.size;
    }
  }
  const keep = new Set(items.map(item => `${item.sha256}.txt`));
  for (const entry of outboxDir().list()) {
    if (entry instanceof File && (entry.name === 'state.json' || keep.has(entry.name))) continue;
    entry.delete();
  }
  const tagKey = typeof raw.tagKey === 'string' && isHex(raw.tagKey, 16) ? raw.tagKey : undefined;
  const state: OutboxState = { items, seen: seenKeys(raw.seen), ...budget, ...(tagKey ? { tagKey } : {}) };
  await writeState(state);
  return state;
}

/** The key behind this phone's car tags, made with `make` (16 random bytes, hex) the first time. */
export function phoneTagKey(make: () => string, now = Date.now()): Promise<string> {
  return serialized(async () => {
    const state = await readState(now);
    if (state.tagKey) return state.tagKey;
    const key = make();
    if (!isHex(key, 16)) throw new Error('crash-tag-key');
    state.tagKey = key;
    await writeState(state);
    return key;
  });
}

export function loadOutboxState(now = Date.now()): Promise<OutboxState> { return serialized(() => readState(now)); }
export const isPaused = (state: OutboxState, now = Date.now()) => state.pausedUntil > now;
export const isSeen = (state: OutboxState, carId: string, key: string) => state.seen[carId]?.includes(key) ?? false;

export function markSeen(carId: string, keys: string[], now = Date.now()): Promise<void> {
  if (!keys.length) return Promise.resolve();
  return serialized(async () => {
    const state = await readState(now);
    state.seen[carId] = [...new Set([...(state.seen[carId] ?? []), ...keys])].slice(-200);
    await writeState(state);
  });
}

export function enqueueReport(text: string, app: string,
  opts: { test?: boolean; now?: number; permitted?: () => boolean } = {},
): Promise<{ queued: boolean; sha256: string }> {
  const now = opts.now ?? Date.now();
  const hash = hashText(text);
  const permitted = opts.permitted ?? (() => true);
  return serialized(async () => {
    const state = await readState(now);
    const check = validateReport(text, { requireScrubbed: true, testMode: opts.test });
    if (!permitted() || isPaused(state, now) || !check.ok || check.app !== app || state.items.some(i => i.sha256 === hash)) return { queued: false, sha256: hash };
    await reportFile(hash).write(text);
    if (!permitted()) { discard(hash); return { queued: false, sha256: hash }; }
    state.items.push({ sha256: hash, app, size: utf8ByteLength(text), createdAt: now,
      attempts: 0, nextAttemptAt: now, ...(opts.test ? { test: true } : {}) });
    while (state.items.length > OUTBOX_MAX_FILES || state.items.reduce((n, i) => n + i.size, 0) > OUTBOX_MAX_BYTES) discard(state.items.shift()!.sha256);
    await writeState(state);
    return { queued: true, sha256: hash };
  });
}

export function dueReports(now = Date.now()): Promise<OutboxItem[]> {
  return serialized(async () => {
    const state = await readState(now);
    return isPaused(state, now) ? [] : state.items.filter(i => i.nextAttemptAt <= now).slice(0, remainingToday(state, now));
  });
}

export async function readQueuedReport(hash: string): Promise<string | null> {
  try {
    const file = reportFile(hash);
    if (!file.exists || file.size > CRASH_RULES.maxBytes) return null;
    const text = await file.text();
    return hashText(text) === hash && validateReport(text, { requireScrubbed: true, testMode: true }).ok ? text : null;
  } catch { return null; }
}

export function recordDropped(hash: string, now = Date.now()): Promise<void> {
  return serialized(async () => {
    const state = await readState(now);
    discard(hash);
    state.items = state.items.filter(i => i.sha256 !== hash);
    await writeState(state);
  });
}
export const recordSent = recordDropped;
export const retryDelayMs = (attempts: number) => Math.min(86_400_000, 3_600_000 * 2 ** Math.max(0, attempts - 1));

export function recordRetry(hash: string, now = Date.now()): Promise<void> {
  return serialized(async () => {
    const state = await readState(now);
    const item = state.items.find(i => i.sha256 === hash);
    if (!item) return;
    item.attempts++;
    item.nextAttemptAt = now + retryDelayMs(item.attempts);
    await writeState(state);
  });
}

export function recordGone(now = Date.now()): Promise<void> {
  return serialized(async () => {
    await pauseUploads(now);
    const state = await readState(now);
    for (const item of state.items) discard(item.sha256);
    state.items = [];
    await writeState(state);
  });
}

export function clearOutbox(): Promise<void> {
  return serialized(async () => {
    ensureDirectory(outboxDir());
    let legacy: Record<string, unknown> = {};
    try {
      const index = stateFile();
      if (index.exists && index.size <= 65_536) legacy = JSON.parse(await index.text()) ?? {};
    } catch { /* Clearing payloads does not depend on reading their content. */ }
    const budget = await readBudget(Date.now(), legacy);
    for (const entry of outboxDir().list()) entry.delete();
    await writeState({ items: [], seen: seenKeys(legacy.seen), ...budget });
  });
}
