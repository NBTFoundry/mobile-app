// SPDX-License-Identifier: MPL-2.0
/** "Update all" on one bar: the bytes sent of every package, then the car's installs. */
import type { Status } from '../protocol/replies';

const share = (done: number, total: number) => (total > 0 ? Math.min(1, Math.max(0, done / total)) : 0);

/** The share of all packages' bytes sent once package `index` (from 0) sent `sent` of its own. */
export function sentShare(sizes: number[], index: number, sent: number): number {
  const total = sizes.reduce((a, b) => a + b, 0);
  const before = sizes.slice(0, index).reduce((a, b) => a + b, 0);
  return share(before + Math.min(sent, sizes[index] ?? 0), total);
}

/** Between a batch's packages (checked, kept or left out): still sending, the next one follows. */
export const betweenPackages = (status: Status, index: number, count: number) =>
  index < count - 1 && ['waiting', 'staged', 'failed'].includes(status.state);

/** The car's place in a batch's installs, `<app> (<index> of <count>)`. */
export function installPlace(status: Status): { app: string; index: number; count: number } | undefined {
  const step = /^([a-z0-9_-]{1,48}) \((\d+) of (\d+)\)$/.exec(status.message);
  if (status.state !== 'installing' || !step) return undefined;
  return { app: step[1]!, index: Number(step[2]), count: Number(step[3]) };
}

/** The share of a batch's installs done: those before the one under way. */
export function installShare(status: Status): number | undefined {
  const place = installPlace(status);
  return place ? share(place.index - 1, place.count) : undefined;
}
