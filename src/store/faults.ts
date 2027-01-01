// SPDX-License-Identifier: MPL-2.0
/** What the phone's own system answered when something failed, for a report's log only: fixed words
 * and numbers, kept for this app session. */
export type Fault = { at: number; text: string };

let faults: Fault[] = [];

export function noteFault(text: string): void {
  faults = [...faults, { at: Date.now(), text }].slice(-30);
}

/** Oldest first. */
export const notedFaults = (): readonly Fault[] => faults;
