// SPDX-License-Identifier: MPL-2.0
import { Directory, File } from 'expo-file-system';

let queue: Promise<unknown> = Promise.resolve();
export function serialized<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

/** A failed replacement leaves a temporary file for recovery, never a partial index. */
export async function writeJSON(file: File, value: unknown): Promise<void> {
  const temporary = new File(`${file.uri}.tmp`);
  await temporary.write(JSON.stringify(value));
  await temporary.move(file, { overwrite: true });
}

export function ensureDirectory(dir: Directory): void {
  if (!dir.exists) dir.create({ intermediates: true });
}

export const plainInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
