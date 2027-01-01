// SPDX-License-Identifier: MPL-2.0
/** What this app did since it was opened, as a log a bug report can carry. */
import { activities } from '../store/activity';
import { notedFaults } from '../store/faults';
import { maskLog, type LogName } from './rules';

/** A log of a report, masked. */
export type ReportLog = { name: LogName; text: string };

/** This session's actions, oldest first: when, how each ended, its title and last message; between
 * them, what the phone's system answered when joining the car failed. Never the car's name. */
export function phoneLog(): ReportLog | undefined {
  const lines = [
    ...[...activities()].reverse().map(a => ({ at: a.startedAt, text: `${a.phase} ${a.title}: ${a.detail}` })),
    ...notedFaults(),
  ].sort((a, b) => a.at - b.at);
  const text = maskLog(lines.map(line => `${new Date(line.at).toISOString()} ${line.text}`).join('\n'));
  return text.trim() ? { name: 'phone', text: `${text}\n` } : undefined;
}
