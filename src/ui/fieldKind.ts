// SPDX-License-Identifier: MPL-2.0
/** Which field shows a choice among declared values (an application's setting, a companion
 * page's choice). No React here: tests use it. */

/** `switch`: on and off; `stepper`: a scale of numbers (after `off` at most), − and +;
 * `segments`: up to four short choices side by side; `list`: the others, in a dialog. */
export type FieldKind = 'switch' | 'stepper' | 'segments' | 'list';

const NUMBER = /^-?\d+(\.\d+)?$/;
/** Characters of all choices together that still fit side by side on a phone. */
const SEGMENTS_CHARS = 28;

export function fieldKind(choices: readonly string[]): FieldKind {
  if (choices.length === 2 && choices.includes('on') && choices.includes('off')) return 'switch';
  if (choices.length >= 3 && choices.every((c, i) => NUMBER.test(c) || (i === 0 && c === 'off'))) return 'stepper';
  if (choices.length >= 2 && choices.length <= 4 && choices.join('').length <= SEGMENTS_CHARS) return 'segments';
  return 'list';
}
