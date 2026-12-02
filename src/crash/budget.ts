// SPDX-License-Identifier: MPL-2.0
/** Pacing survives queue cleanup, privacy migrations and lost index files. */
import { File, Paths } from 'expo-file-system';
import { plainInt, serialized, writeJSON } from './disk';

export const DAILY_UPLOAD_CAP = 10;
export const PAUSE_410_MS = 30 * 86_400_000;
export const utcDay = (now: number): string => new Date(now).toISOString().slice(0, 10);
type Budget = { sentDay: string; sentCount: number; pausedUntil: number };
const file = () => new File(Paths.document, 'crash-upload-budget.json');

export async function readBudget(now: number, legacy?: Record<string, unknown>): Promise<Budget> {
  const stored = file();
  if (!stored.exists) {
    const old = legacy ?? {};
    const budget = {
      sentDay: old.revision === 2 ? utcDay(now) : typeof old.sentDay === 'string' ? old.sentDay : utcDay(now),
      sentCount: old.revision === 2 ? DAILY_UPLOAD_CAP : plainInt(old.sentCount) ? Math.min(DAILY_UPLOAD_CAP, old.sentCount) : 0,
      pausedUntil: plainInt(old.pausedUntil) ? old.pausedUntil : 0,
    };
    await writeJSON(stored, budget);
    return budget;
  }
  try {
    if (stored.size > 2048) throw new Error('budget-size');
    const raw = JSON.parse(await stored.text()) as Budget | null;
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.sentDay) || !plainInt(raw.sentCount) || !plainInt(raw.pausedUntil)) throw new Error('budget-format');
    return raw;
  } catch {
    // The queue index mirrors the pause: a corrupt pacing file must not end a 410 pause early.
    const mirrored = legacy && plainInt(legacy.pausedUntil) ? legacy.pausedUntil : 0;
    const closed = { sentDay: utcDay(now), sentCount: DAILY_UPLOAD_CAP, pausedUntil: mirrored };
    await writeJSON(stored, closed);
    return closed;
  }
}

export function remainingToday(budget: Budget, now: number): number {
  return Math.max(0, DAILY_UPLOAD_CAP - (budget.sentDay === utcDay(now) ? budget.sentCount : 0));
}

/** Reserve durably before fetching. Failure or cancellation never refunds a started attempt. */
export function reserveUpload(now: number, permitted: () => boolean): Promise<boolean> {
  return serialized(async () => {
    const budget = await readBudget(now);
    if (!permitted() || budget.pausedUntil > now || remainingToday(budget, now) === 0) return false;
    budget.sentCount = budget.sentDay === utcDay(now) ? budget.sentCount + 1 : 1;
    budget.sentDay = utcDay(now);
    await writeJSON(file(), budget);
    return permitted();
  });
}

/** Called inside the shared disk serialization. */
export async function pauseUploads(now: number): Promise<void> {
  const budget = await readBudget(now);
  budget.pausedUntil = now + PAUSE_410_MS;
  await writeJSON(file(), budget);
}
