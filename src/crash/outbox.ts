// SPDX-License-Identifier: MPL-2.0
/** Persistent bounded outbox for scrubbed crash reports (`crash-outbox/<sha256>.txt`), plus seen
 * report keys per car and upload pacing/pause state. */
import { Directory, File, Paths } from 'expo-file-system';
import { isHex, toHex } from '../protocol/bytes';
import { sha256 } from '../protocol/sha256';
import { encodeUtf8, utf8ByteLength } from './report';

export const OUTBOX_MAX_FILES = 20;
export const OUTBOX_MAX_BYTES = 1024 * 1024;
export const OUTBOX_MAX_AGE_MS = 14 * 86_400_000;
export const DAILY_UPLOAD_CAP = 10;
export const PAUSE_410_MS = 30 * 86_400_000;
const BASE_RETRY_MS = 3_600_000;
const MAX_RETRY_MS = 24 * 3_600_000;
const MAX_SEEN_PER_CAR = 200;

export type OutboxItem = {
  sha256: string;
  app: string;
  size: number;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  test?: boolean;
};

export type OutboxState = {
  items: OutboxItem[];
  seen: Record<string, string[]>;
  sentDay: string;
  sentCount: number;
  pausedUntil: number;
};

const emptyState = (): OutboxState => ({
  items: [],
  seen: {},
  sentDay: '',
  sentCount: 0,
  pausedUntil: 0,
});

const outboxDir = () => new Directory(Paths.document, 'crash-outbox');
const stateFile = () => new File(outboxDir(), 'state.json');
export const reportFile = (hash: string) => new File(outboxDir(), `${hash}.txt`);

const isPlainInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

function checkState(raw: unknown): OutboxState {
  if (!raw || typeof raw !== 'object') return emptyState();
  const s = raw as Record<string, unknown>;
  const items: OutboxItem[] = [];
  if (Array.isArray(s.items)) {
    for (const entry of s.items.slice(0, OUTBOX_MAX_FILES * 2)) {
      if (!entry || typeof entry !== 'object') continue;
      const e = entry as Record<string, unknown>;
      if (typeof e.sha256 !== 'string' || !isHex(e.sha256, 32)
        || typeof e.app !== 'string' || !/^[a-z0-9_-]{1,48}$/.test(e.app)
        || !isPlainInt(e.size) || e.size <= 0
        || !isPlainInt(e.createdAt) || !isPlainInt(e.attempts) || !isPlainInt(e.nextAttemptAt)) {
        continue;
      }
      if (!reportFile(e.sha256).exists) continue;
      items.push({
        sha256: e.sha256,
        app: e.app,
        size: e.size,
        createdAt: e.createdAt,
        attempts: e.attempts,
        nextAttemptAt: e.nextAttemptAt,
        ...(e.test === true ? { test: true } : {}),
      });
    }
  }
  const seen: Record<string, string[]> = {};
  if (s.seen && typeof s.seen === 'object' && !Array.isArray(s.seen)) {
    for (const [carId, keys] of Object.entries(s.seen as Record<string, unknown>)) {
      if (!/^[0-9a-f]{16}$/.test(carId) || !Array.isArray(keys)) continue;
      seen[carId] = keys
        .filter((k): k is string => typeof k === 'string' && k.length > 0 && k.length <= 120)
        .slice(-MAX_SEEN_PER_CAR);
    }
  }
  const sentDay = typeof s.sentDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s.sentDay) ? s.sentDay : '';
  const sentCount = isPlainInt(s.sentCount) ? s.sentCount : 0;
  const pausedUntil = isPlainInt(s.pausedUntil) ? s.pausedUntil : 0;
  return { items, seen, sentDay, sentCount, pausedUntil };
}

let queue: Promise<unknown> = Promise.resolve();
function serialized<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

async function readStateRaw(): Promise<OutboxState> {
  try {
    const file = stateFile();
    if (!file.exists) return emptyState();
    return checkState(JSON.parse(await file.text()));
  } catch {
    return emptyState();
  }
}

async function writeStateRaw(state: OutboxState): Promise<void> {
  if (!outboxDir().exists) outboxDir().create({ intermediates: true });
  await stateFile().write(JSON.stringify(state));
}

function deleteFileQuiet(hash: string): void {
  try {
    const file = reportFile(hash);
    if (file.exists) file.delete();
  } catch {
    // Best-effort cleanup.
  }
}

function pruneExpired(state: OutboxState, now: number): boolean {
  const cutoff = now - OUTBOX_MAX_AGE_MS;
  const kept: OutboxItem[] = [];
  let changed = false;
  for (const item of state.items) {
    if (item.createdAt < cutoff || !reportFile(item.sha256).exists) {
      deleteFileQuiet(item.sha256);
      changed = true;
    } else {
      kept.push(item);
    }
  }
  state.items = kept;
  return changed;
}

export const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);

export function loadOutboxState(now = Date.now()): Promise<OutboxState> {
  return serialized(async () => {
    const state = await readStateRaw();
    if (pruneExpired(state, now)) await writeStateRaw(state);
    return state;
  });
}

export function isPaused(state: OutboxState, now = Date.now()): boolean {
  return state.pausedUntil > now;
}

export function remainingToday(state: OutboxState, now = Date.now()): number {
  const day = utcDay(now);
  const used = state.sentDay === day ? state.sentCount : 0;
  return Math.max(0, DAILY_UPLOAD_CAP - used);
}

export function isSeen(state: OutboxState, carId: string, key: string): boolean {
  return state.seen[carId]?.includes(key) ?? false;
}

export function markSeen(carId: string, keys: string[]): Promise<void> {
  if (!keys.length) return Promise.resolve();
  return serialized(async () => {
    const state = await readStateRaw();
    const list = state.seen[carId] ?? [];
    for (const key of keys) {
      if (!list.includes(key)) list.push(key);
    }
    state.seen[carId] = list.slice(-MAX_SEEN_PER_CAR);
    await writeStateRaw(state);
  });
}

export function enqueueReport(
  text: string,
  app: string,
  opts: { test?: boolean; now?: number } = {},
): Promise<{ queued: boolean; sha256: string }> {
  const now = opts.now ?? Date.now();
  const bytes = encodeUtf8(text);
  const hash = toHex(sha256(bytes));
  const size = utf8ByteLength(text);
  return serialized(async () => {
    const state = await readStateRaw();
    pruneExpired(state, now);
    if (state.pausedUntil > now) return { queued: false, sha256: hash };
    if (state.items.some(i => i.sha256 === hash)) return { queued: false, sha256: hash };

    if (!outboxDir().exists) outboxDir().create({ intermediates: true });
    await reportFile(hash).write(text);

    state.items.push({
      sha256: hash,
      app,
      size,
      createdAt: now,
      attempts: 0,
      nextAttemptAt: now,
      ...(opts.test ? { test: true } : {}),
    });

    let total = state.items.reduce((sum, i) => sum + i.size, 0);
    while (state.items.length > OUTBOX_MAX_FILES || total > OUTBOX_MAX_BYTES) {
      const oldest = state.items.shift();
      if (!oldest) break;
      total -= oldest.size;
      deleteFileQuiet(oldest.sha256);
    }
    await writeStateRaw(state);
    return { queued: true, sha256: hash };
  });
}

export function dueReports(now = Date.now()): Promise<OutboxItem[]> {
  return serialized(async () => {
    const state = await readStateRaw();
    const changed = pruneExpired(state, now);
    if (changed) await writeStateRaw(state);
    if (state.pausedUntil > now) return [];
    const cap = remainingToday(state, now);
    if (cap <= 0) return [];
    return state.items.filter(item => item.nextAttemptAt <= now).slice(0, cap);
  });
}

export async function readQueuedReport(hash: string): Promise<string | null> {
  try {
    const file = reportFile(hash);
    if (!file.exists) return null;
    return await file.text();
  } catch {
    return null;
  }
}

export function recordSent(hash: string, now = Date.now()): Promise<void> {
  return serialized(async () => {
    const state = await readStateRaw();
    state.items = state.items.filter(i => i.sha256 !== hash);
    deleteFileQuiet(hash);
    const day = utcDay(now);
    state.sentCount = state.sentDay === day ? state.sentCount + 1 : 1;
    state.sentDay = day;
    await writeStateRaw(state);
  });
}

export function recordDropped(hash: string): Promise<void> {
  return serialized(async () => {
    const state = await readStateRaw();
    state.items = state.items.filter(i => i.sha256 !== hash);
    deleteFileQuiet(hash);
    await writeStateRaw(state);
  });
}

export function retryDelayMs(attemptsAfterFailure: number): number {
  const power = Math.max(0, attemptsAfterFailure - 1);
  return Math.min(MAX_RETRY_MS, BASE_RETRY_MS * 2 ** power);
}

export function recordRetry(hash: string, now = Date.now()): Promise<void> {
  return serialized(async () => {
    const state = await readStateRaw();
    const item = state.items.find(i => i.sha256 === hash);
    if (!item) return;
    item.attempts += 1;
    item.nextAttemptAt = now + retryDelayMs(item.attempts);
    await writeStateRaw(state);
  });
}

export function recordGone(now = Date.now()): Promise<void> {
  return serialized(async () => {
    const state = await readStateRaw();
    for (const item of state.items) deleteFileQuiet(item.sha256);
    state.items = [];
    state.pausedUntil = now + PAUSE_410_MS;
    await writeStateRaw(state);
  });
}

export function clearOutbox(): Promise<void> {
  return serialized(async () => {
    const state = await readStateRaw();
    for (const item of state.items) deleteFileQuiet(item.sha256);
    try {
      const dir = outboxDir();
      if (dir.exists) {
        for (const entry of dir.list()) {
          if (entry instanceof File && entry.name.endsWith('.txt')) entry.delete();
        }
      }
    } catch {
      // Best-effort cleanup of stray report files.
    }
    state.items = [];
    await writeStateRaw(state);
  });
}
