// SPDX-License-Identifier: MPL-2.0
/** Automatic car crash report detection, scrubbing, queuing, and upload with back-off. */
import { File, Paths } from 'expo-file-system';
import { AppState } from 'react-native';
import { currentConnection, subscribeConnection } from '../car/connection';
import { listCrashes, readCrash } from '../protocol/actions';
import type { CarCrash } from '../protocol/replies';
import type { CarSession } from '../protocol/session';
import { updatesEnabled } from '../store/appUpdate';
import type { CarRecord } from '../store/cars';
import { parseCrashIntake, type Catalog } from '../store/catalog';
import { keepCrashReports, preferences } from '../store/preferences';
import { WHATS_NEW_ID } from '../whatsNew';
import { CarLink } from '../../modules/car-link';
import {
  clearOutbox,
  dueReports,
  enqueueReport,
  isPaused,
  isSeen,
  loadOutboxState,
  markSeen,
  readQueuedReport,
  recordDropped,
  recordGone,
  recordRetry,
  recordSent,
} from './outbox';
import { scrubReport } from './scrub';

const MAX_READ_PER_SESSION = 8;
const UPLOAD_TIMEOUT_MS = 15_000;

type DevTestConfig = { url: string; allowTestApp: boolean };

async function readDevTestConfig(): Promise<DevTestConfig | undefined> {
  if (!__DEV__) return undefined;
  try {
    const file = new File(Paths.document, 'crash-test-intake.json');
    if (!file.exists) return undefined;
    const raw = JSON.parse(await file.text()) as { url?: unknown; allowTestApp?: unknown } | null;
    const url = parseCrashIntake(raw?.url);
    return url ? { url, allowTestApp: raw?.allowTestApp !== false } : undefined;
  } catch {
    return undefined;
  }
}

function noticeShown(): boolean {
  const seen = preferences().whatsNew;
  return typeof seen === 'number' && seen >= WHATS_NEW_ID;
}

function crashReportsEnabled(): boolean {
  return preferences().crashReports !== false;
}

/** Switches car crash report uploads on or off; turning off deletes the queue at once. */
export async function chooseCrashReports(on: boolean): Promise<void> {
  await keepCrashReports(on);
  if (!on) await clearOutbox();
}

export type CollectOptions = {
  now?: number;
  phoneVersion?: string;
  crashes?: CarCrash[];
};

/** Quietly checks the car for unseen crash reports, scrubs them, and writes them to the outbox. */
export async function collectFromCar(
  car: CarRecord,
  session: CarSession,
  catalog: Catalog | undefined,
  opts: CollectOptions = {},
): Promise<number> {
  try {
    if (!crashReportsEnabled() || !noticeShown()) return 0;
    const devConfig = await readDevTestConfig();
    const isTestMode = __DEV__ && (!!devConfig || !!car.desk);
    if (!updatesEnabled() && !isTestMode) return 0;
    const intakeUrl = devConfig?.url ?? catalog?.crashIntake;
    if (!intakeUrl) return 0;

    const now = opts.now ?? Date.now();
    const state = await loadOutboxState(now);
    if (isPaused(state, now)) return 0;

    const crashes = opts.crashes ?? await listCrashes(session);
    if (!crashes || !crashes.length) return 0;

    const allowedApps = new Set<string>(['manager', ...(catalog?.apps.map(a => a.id) ?? [])]);
    const allowTestApp = isTestMode && (devConfig?.allowTestApp ?? true);
    if (allowTestApp) allowedApps.add('test');

    const fresh = crashes
      .filter(c => allowedApps.has(c.app))
      .map(c => ({ crash: c, key: `${c.app}/${c.report}/${c.time}` }))
      .filter(({ key }) => !isSeen(state, car.id, key))
      .slice(0, MAX_READ_PER_SESSION);
    if (!fresh.length) return 0;

    const phoneVersion = opts.phoneVersion ?? CarLink.appVersion().name;
    const newlySeen: string[] = [];
    let queued = 0;
    for (const { crash, key } of fresh) {
      let tempUri: string | undefined;
      try {
        const reply = await readCrash(session, crash);
        tempUri = reply.uri;
        const tempFile = new File(reply.uri);
        const raw = await tempFile.text();
        newlySeen.push(key);
        const scrubbed = scrubReport(raw, phoneVersion, { testMode: isTestMode });
        if (scrubbed) {
          const added = await enqueueReport(scrubbed, crash.app, { test: isTestMode, now });
          if (added.queued) queued++;
        }
      } catch {
        // Keep moving through remaining reports; unreadable items are retried next session.
      } finally {
        if (tempUri) {
          try {
            const tempFile = new File(tempUri);
            if (tempFile.exists) tempFile.delete();
          } catch {
            // Best-effort temp cleanup.
          }
        }
      }
    }
    await markSeen(car.id, newlySeen);
    return queued;
  } catch {
    return 0;
  }
}

let flushing: Promise<number> | undefined;

/** Sends due queued reports over the phone's Internet connection with exponential back-off. */
export function flushOutbox(catalog: Catalog | undefined, now = Date.now()): Promise<number> {
  if (flushing) return flushing;
  flushing = flushOutboxInner(catalog, now).finally(() => {
    flushing = undefined;
  });
  return flushing;
}

async function flushOutboxInner(catalog: Catalog | undefined, now: number): Promise<number> {
  if (!crashReportsEnabled()) {
    await clearOutbox();
    return 0;
  }
  if (!noticeShown()) return 0;
  const devConfig = await readDevTestConfig();
  const isTestMode = __DEV__ && (!!devConfig || !!catalog?.crashIntake);
  if (!updatesEnabled() && !isTestMode) return 0;
  if (currentConnection().state !== 'none') return 0;

  const intakeUrl = devConfig?.url ?? catalog?.crashIntake;
  if (!intakeUrl) return 0;

  const due = await dueReports(now);
  if (!due.length) return 0;

  let sent = 0;
  for (const item of due) {
    if (!crashReportsEnabled()) {
      await clearOutbox();
      break;
    }
    if (!item.test && !updatesEnabled()) {
      await recordDropped(item.sha256);
      continue;
    }
    if (item.test && !__DEV__) {
      await recordDropped(item.sha256);
      continue;
    }
    const body = await readQueuedReport(item.sha256);
    if (!body) {
      await recordDropped(item.sha256);
      continue;
    }
    const url = `${intakeUrl}/v1/report${item.test ? '?test=1' : ''}`;
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), UPLOAD_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body,
        credentials: 'omit',
        signal: abort.signal,
      });
      if (response.status === 200 || response.status === 201) {
        await recordSent(item.sha256, now);
        sent++;
      } else if (response.status === 410) {
        await recordGone(now);
        break;
      } else if (response.status === 429 || response.status >= 500) {
        await recordRetry(item.sha256, now);
        break;
      } else if (response.status >= 400 && response.status < 500) {
        await recordDropped(item.sha256);
      } else {
        await recordRetry(item.sha256, now);
        break;
      }
    } catch {
      await recordRetry(item.sha256, now);
      break;
    } finally {
      clearTimeout(timer);
    }
  }
  return sent;
}

/** Flushes the outbox on start-up, returning to foreground, and leaving the car's Wi-Fi. */
export function followCrashUploads(getCatalog: () => Catalog | undefined): () => void {
  const trigger = () => void flushOutbox(getCatalog());
  trigger();
  let wasOnCar = currentConnection().state !== 'none';
  const unsubApp = AppState.addEventListener('change', state => {
    if (state === 'active') trigger();
  });
  const unsubConn = subscribeConnection(conn => {
    const onCar = conn.state !== 'none';
    if (wasOnCar && !onCar) trigger();
    wasOnCar = onCar;
  });
  return () => {
    unsubApp.remove();
    unsubConn();
  };
}
