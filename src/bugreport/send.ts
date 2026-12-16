// SPDX-License-Identifier: MPL-2.0
/** Sends a queued bug report to the intake part by part, the report itself last; what could not
 * go stays queued and is tried again when the app opens, comes back or leaves the car. */
import { AppState } from 'react-native';
import { subscribeConnection } from '../car/connection';
import { readDevTestConfig } from '../crash/upload';
import type { Catalog } from '../store/catalog';
import { endReport, loadQueue, markPartSent, partFile, type Part, type Queued } from './queue';

/** `later`: no connection or the intake is busy; `off`: it takes no reports for now; `refused`:
 * it will never take this one. */
export type SendResult = 'sent' | 'later' | 'off' | 'refused';

const TEXT_TIMEOUT_MS = 20_000;
const IMAGE_TIMEOUT_MS = 90_000;

/** Where reports go: the catalog's intake, or a developer's own in a development build. */
export async function intakeUrl(catalog: Catalog | undefined): Promise<string | undefined> {
  return (await readDevTestConfig())?.url ?? catalog?.crashIntake;
}

async function post(url: string, part: Part, id: string): Promise<number | undefined> {
  const file = partFile(id, part.path);
  const image = part.path.startsWith('image/');
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), image ? IMAGE_TIMEOUT_MS : TEXT_TIMEOUT_MS);
  try {
    const body = image ? await file.bytes() : await file.text();
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': part.type }, body,
      credentials: 'omit', signal: abort.signal });
    return response.status;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function sendOne(report: Queued, intake: string, onProgress?: (done: number, total: number) => void): Promise<SendResult> {
  // A test report from a development build never goes out of a release build.
  if (report.test && !__DEV__) {
    await endReport(report.id, false);
    return 'refused';
  }
  const total = report.parts.length;
  let done = report.parts.filter(part => part.sent).length;
  onProgress?.(done, total);
  for (const part of report.parts) {
    if (part.sent) continue;
    const status = await post(`${intake}/v1/bug/${report.id}/${part.path}${report.test ? '?test=1' : ''}`, part, report.id);
    if (status === undefined || status === 429 || status >= 500) return 'later';
    if (status === 410) return 'off';
    const taken = status === 200 || status === 201;
    if (part.path === 'report') {
      await endReport(report.id, taken);
      return taken ? 'sent' : 'refused';
    }
    // A log or picture the intake refuses for good is left out; the report still goes.
    await markPartSent(report.id, part.path);
    onProgress?.(++done, total);
  }
  return 'later';
}

let busy: Promise<unknown> = Promise.resolve();
const oneAtATime = <T>(run: () => Promise<T>): Promise<T> => {
  const next = busy.then(run, run);
  busy = next.catch(() => undefined);
  return next;
};

/** Sends one queued report now. */
export function sendReport(id: string, catalog: Catalog | undefined,
  onProgress?: (done: number, total: number) => void): Promise<SendResult> {
  return oneAtATime(async () => {
    const report = (await loadQueue()).reports.find(entry => entry.id === id);
    if (!report) return 'refused';
    const intake = await intakeUrl(catalog);
    return intake ? sendOne(report, intake, onProgress) : 'later';
  }).catch(() => 'later' as const);
}

/** Tries every queued report; how many went. */
export function sendQueued(catalog: Catalog | undefined): Promise<number> {
  return oneAtATime(async () => {
    const { reports } = await loadQueue();
    const intake = reports.length ? await intakeUrl(catalog) : undefined;
    if (!intake) return 0;
    let sent = 0;
    for (const report of reports) {
      const result = await sendOne(report, intake);
      if (result === 'sent') sent++;
      else if (result !== 'refused') break;
    }
    return sent;
  }).catch(() => 0);
}

/** Tries the queued reports at start-up, when the app comes back and when it leaves the car. */
export function followReportUploads(getCatalog: () => Catalog | undefined): () => void {
  const trigger = () => void sendQueued(getCatalog());
  trigger();
  const app = AppState.addEventListener('change', state => { if (state === 'active') trigger(); });
  let onCar = false;
  const connection = subscribeConnection(conn => {
    const now = conn.state !== 'none';
    if (onCar && !now) trigger();
    onCar = now;
  });
  return () => {
    app.remove();
    connection();
  };
}
