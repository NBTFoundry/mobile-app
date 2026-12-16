// SPDX-License-Identifier: MPL-2.0
/** Bug reports written but not sent yet, part by part, and the codes of the last ones sent.
 * Everything read back is checked: an entry that is off is dropped with its files. */
import { Directory, File, Paths } from 'expo-file-system';
import { ensureDirectory, plainInt, serialized, writeJSON } from '../crash/disk';
import { BUG_RULES, isReportId } from './rules';

export const QUEUE_MAX = 3;
export const QUEUE_MAX_AGE_MS = 14 * 86_400_000;
const HISTORY_MAX = 5;
const PART = /^(report|log\/(manager|system|app|crash|phone)|image\/[1-3])$/;
const TYPES = ['text/plain; charset=utf-8', 'image/png', 'image/jpeg', 'image/webp', 'image/heic', 'image/avif'];

/** `path`: where the intake takes it (`log/manager`, `image/1`, `report`); `sent`: done, its file is gone. */
export type Part = { path: string; type: string; sent: boolean };
/** A report waiting; its last part is the report itself, which ends it. */
export type Queued = { id: string; createdAt: number; test: boolean; parts: Part[] };
export type Sent = { id: string; sentAt: number };
export type ReportQueue = { reports: Queued[]; history: Sent[] };

export type NewPart = { path: string; type: string } & ({ text: string } | { uri: string });

const dir = () => new Directory(Paths.document, 'bug-reports');
const indexFile = () => new File(dir(), 'index.json');
const fileName = (id: string, path: string) => `${id}-${path.replace('/', '-')}`;
export const partFile = (id: string, path: string) => new File(dir(), fileName(id, path));
const sizeLimit = (path: string) => path === 'report' ? BUG_RULES.maxReportBytes
  : path.startsWith('image/') ? BUG_RULES.maxImageBytes : BUG_RULES.maxLogBytes;

function checkQueued(raw: unknown, now: number): Queued | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const e = raw as Record<string, unknown>;
  if (!isReportId(e.id) || !plainInt(e.createdAt) || e.createdAt > now || e.createdAt < now - QUEUE_MAX_AGE_MS
    || !Array.isArray(e.parts) || !e.parts.length || e.parts.length > BUG_RULES.maxParts) return undefined;
  const parts: Part[] = [];
  for (const entry of e.parts as Record<string, unknown>[]) {
    if (!entry || typeof entry.path !== 'string' || !PART.test(entry.path) || typeof entry.type !== 'string'
      || !TYPES.includes(entry.type) || parts.some(part => part.path === entry.path)) return undefined;
    const sent = entry.sent === true;
    const file = partFile(e.id, entry.path);
    if (!sent && (!file.exists || file.size <= 0 || file.size > sizeLimit(entry.path))) return undefined;
    parts.push({ path: entry.path, type: entry.type, sent });
  }
  const last = parts.at(-1)!;
  return last.path === 'report' && !last.sent ? { id: e.id, createdAt: e.createdAt, test: e.test === true, parts } : undefined;
}

async function read(now: number): Promise<ReportQueue> {
  ensureDirectory(dir());
  let raw: Record<string, unknown> = {};
  try {
    const file = indexFile();
    if (file.exists && file.size <= 65_536) {
      const value: unknown = JSON.parse(await file.text());
      if (value && typeof value === 'object' && !Array.isArray(value)) raw = value as Record<string, unknown>;
    }
  } catch { /* An unreadable index: its files are removed below. */ }
  const reports: Queued[] = [];
  for (const entry of Array.isArray(raw.reports) ? raw.reports.slice(-QUEUE_MAX) : []) {
    const report = checkQueued(entry, now);
    if (report && !reports.some(other => other.id === report.id)) reports.push(report);
  }
  const history: Sent[] = [];
  for (const entry of Array.isArray(raw.history) ? (raw.history as Record<string, unknown>[]).slice(-HISTORY_MAX) : []) {
    if (entry && isReportId(entry.id) && plainInt(entry.sentAt)) history.push({ id: entry.id, sentAt: entry.sentAt });
  }
  const keep = new Set(['index.json']);
  for (const report of reports) for (const part of report.parts) if (!part.sent) keep.add(fileName(report.id, part.path));
  for (const entry of dir().list()) if (!(entry instanceof File) || !keep.has(entry.name)) entry.delete();
  return { reports, history };
}

const write = (queue: ReportQueue) => writeJSON(indexFile(), { revision: 1, ...queue });

export function loadQueue(now = Date.now()): Promise<ReportQueue> {
  return serialized(() => read(now));
}

/** Writes a report's parts and queues it; the oldest waiting one leaves when there are too many.
 * False when a part could not be written (nothing is kept then). */
export function queueReport(id: string, parts: NewPart[], test: boolean, now = Date.now()): Promise<boolean> {
  return serialized(async () => {
    const queue = await read(now);
    if (!isReportId(id) || queue.reports.some(report => report.id === id)) return false;
    const written: File[] = [];
    try {
      for (const part of parts) {
        const file = partFile(id, part.path);
        written.push(file);
        if ('text' in part) await file.write(part.text);
        else await new File(part.uri).copy(file);
      }
      const report = checkQueued({ id, createdAt: now, test, parts: parts.map(({ path, type }) => ({ path, type, sent: false })) }, now);
      if (!report) throw new Error('bug-report-parts');
      queue.reports.push(report);
      queue.reports = queue.reports.slice(-QUEUE_MAX);
      await write(queue);
      await read(now); // removes the files of a report that left
      return true;
    } catch {
      for (const file of written) { try { if (file.exists) file.delete(); } catch { /* removed by the next read */ } }
      return false;
    }
  });
}

/** A part the intake took (or refused for good): its file goes. */
export function markPartSent(id: string, path: string, now = Date.now()): Promise<void> {
  return serialized(async () => {
    const queue = await read(now);
    const part = queue.reports.find(report => report.id === id)?.parts.find(p => p.path === path);
    if (!part || part.path === 'report') return;
    part.sent = true;
    await write(queue);
    const file = partFile(id, path);
    if (file.exists) file.delete();
  });
}

/** Ends a report: sent (its code is remembered) or given up. */
export function endReport(id: string, sent: boolean, now = Date.now()): Promise<void> {
  return serialized(async () => {
    const queue = await read(now);
    queue.reports = queue.reports.filter(report => report.id !== id);
    if (sent) queue.history = [...queue.history.filter(entry => entry.id !== id), { id, sentAt: now }].slice(-HISTORY_MAX);
    await write(queue);
    await read(now);
  });
}
