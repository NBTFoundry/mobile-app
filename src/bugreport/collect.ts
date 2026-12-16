// SPDX-License-Identifier: MPL-2.0
/** Logs read from the car for a bug report, in one action; masked before they are kept. */
import { File } from 'expo-file-system';
import { act, anyListener, onCarNetwork } from '../car/operations';
import { t } from '../i18n';
import { listCrashes, readAppLog, readCrash, readManagerLog, readSystemLog } from '../protocol/actions';
import type { CarSession, SavedReply } from '../protocol/session';
import type { CarRecord } from '../store/cars';
import { maskLog, type LogName } from './rules';
import type { ReportLog } from './phoneLog';

/** A log file larger than this is left out: it would not fit in the phone's memory at once. */
const READ_MAX = 32 * 1024 * 1024;

async function masked(read: () => Promise<SavedReply>): Promise<string | undefined> {
  let uri: string | undefined;
  try {
    const saved = await read();
    uri = saved.uri;
    if (!saved.size || saved.size > READ_MAX) return undefined;
    const text = maskLog(await new File(saved.uri).text());
    return text.trim() ? text : undefined;
  } catch {
    // A log the car does not have, or an older manager without it.
    return undefined;
  } finally {
    try { if (uri && new File(uri).exists) new File(uri).delete(); } catch { /* a cache file */ }
  }
}

async function readLogs(session: CarSession, app?: string): Promise<ReportLog[]> {
  const logs: ReportLog[] = [];
  const add = async (name: LogName, read: () => Promise<SavedReply>) => {
    const text = await masked(read);
    if (text) logs.push({ name, text });
  };
  await add('manager', () => readManagerLog(session));
  await add('system', () => readSystemLog(session));
  if (app) await add('app', () => readAppLog(session, app));
  const newest = (await listCrashes(session, app).catch(() => null))?.[0];
  if (newest) await add('crash', () => readCrash(session, newest));
  return logs;
}

/** Reads the car's logs for a report: NBT Manager's, iDrive's, `app`'s and the newest crash
 * report (`app`'s, or any). Undefined when the car could not be reached. */
export function collectCarLogs(car: CarRecord, app?: string): Promise<ReportLog[] | undefined> {
  return act<ReportLog[]>(car.name, t('report.collecting'), t('common.connecting'), id =>
    onCarNetwork(car, async car => {
      const logs = await readLogs(await anyListener(car), app);
      return { value: logs, phase: 'done' as const, detail: t(logs.length ? 'report.collected' : 'report.noLogs') };
    }, id));
}
