// SPDX-License-Identifier: MPL-2.0
/** What this app did since it was opened, as a log a bug report can carry. */
import { activities } from '../store/activity';
import { maskLog, type LogName } from './rules';

/** A log of a report, masked. */
export type ReportLog = { name: LogName; text: string };

/** This session's actions, oldest first: when, how each ended, its title and last message.
 * Never the car's name. */
export function phoneLog(): ReportLog | undefined {
  const lines = [...activities()].reverse().map(a =>
    `${new Date(a.startedAt).toISOString()} ${a.phase} ${a.title}: ${a.detail}`);
  const text = maskLog(lines.join('\n'));
  return text.trim() ? { name: 'phone', text: `${text}\n` } : undefined;
}
