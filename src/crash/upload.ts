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
import { keepCrashReports, markCrashNoticeSeen } from '../store/preferences';
import { crashReportsEnabled, noticeShown, collectionPermit, revokeCrashWork, trackUpload, CRASH_NOTICE_REVISION, setNoticePending } from './policy';
import { reserveUpload } from './budget';
import { CarLink } from '../../modules/car-link';
import {
  clearOutbox,
  dueReports,
  enqueueReport,
  isPaused,
  isSeen,
  loadOutboxState,
  markSeen,
  phoneTagKey,
  readQueuedReport,
  recordDropped,
  recordGone,
  recordRetry,
  recordSent,
} from './outbox';
import { phoneCarTag, scrubReport } from './scrub';

const MAX_READ_PER_SESSION = 8;
const UPLOAD_TIMEOUT_MS = 15_000;

type DevTestConfig = { url: string; allowTestApp: boolean };

/** Development builds only: an intake of the developer's own, from a file on the phone. */
export async function readDevTestConfig(): Promise<DevTestConfig | undefined> {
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

/** Switches car crash report uploads on or off; turning off deletes the queue at once. */
export async function chooseCrashReports(on: boolean): Promise<void> {
  if (!on) revokeCrashWork();
  const saved = await keepCrashReports(on);
  if (!saved && on) await keepCrashReports(false);
  if (!on || !saved) await clearOutbox();
  if (!saved) throw new Error('crash-preference-save');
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
  const permitted = collectionPermit();
  try {
    if (!permitted() || !noticeShown()) return 0;
    const devConfig = await readDevTestConfig();
    const isTestMode = __DEV__ && (!!devConfig || !!car.desk);
    if (!updatesEnabled() && !isTestMode) return 0;
    const intakeUrl = devConfig?.url ?? catalog?.crashIntake;
    if (!intakeUrl) return 0;

    const now = opts.now ?? Date.now();
    const state = await loadOutboxState(now);
    if (isPaused(state, now)) return 0;

    if (!permitted()) return 0;
    const crashes = opts.crashes ?? await listCrashes(session);
    if (!crashes || !crashes.length) return 0;

    const fresh = crashes
      .filter(c => /^[a-z0-9_-]{1,48}$/.test(c.app))
      .map(c => ({ crash: c, key: `${c.app}/${c.report}/${c.time}` }))
      .filter(({ key }) => !isSeen(state, car.id, key))
      .slice(0, MAX_READ_PER_SESSION);
    if (!fresh.length) return 0;

    const phoneVersion = opts.phoneVersion ?? CarLink.appVersion().name;
    const phoneTag = phoneCarTag(await phoneTagKey(() => CarLink.randomHex(16), now), car.id);
    const newlySeen: string[] = [];
    let queued = 0;
    for (const { crash, key } of fresh) {
      let tempUri: string | undefined;
      try {
        if (!permitted()) break;
        const reply = await readCrash(session, crash);
        tempUri = reply.uri;
        if (!permitted()) break;
        const tempFile = new File(reply.uri);
        const raw = await tempFile.text();
        if (!permitted()) break;
        newlySeen.push(key);
        const scrubbed = scrubReport(raw, phoneVersion, { testMode: isTestMode, phoneTag });
        if (scrubbed) {
          const added = await enqueueReport(scrubbed, crash.app, { test: isTestMode, now, permitted });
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
    if (permitted()) await markSeen(car.id, newlySeen, now);
    return queued;
  } catch {
    return 0;
  }
}

let flushing: Promise<number> | undefined;

/** Sends due queued reports over the phone's Internet connection with exponential back-off. */
export function flushOutbox(catalog: Catalog | undefined, now?: number): Promise<number> {
  if (flushing) return flushing;
  flushing = flushOutboxInner(catalog, now).catch(() => 0).finally(() => {
    flushing = undefined;
  });
  return flushing;
}

async function flushOutboxInner(catalog: Catalog | undefined, fixedNow?: number): Promise<number> {
  const clock = () => fixedNow ?? Date.now();
  const permitted = collectionPermit();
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

  const due = await dueReports(clock());
  if (!due.length) return 0;

  let sent = 0;
  for (const item of due) {
    if (!permitted()) {
      break;
    }
    if (!item.test && !updatesEnabled()) {
      await recordDropped(item.sha256, clock());
      continue;
    }
    if (item.test && !__DEV__) {
      await recordDropped(item.sha256, clock());
      continue;
    }
    const body = await readQueuedReport(item.sha256);
    if (!body) {
      await recordDropped(item.sha256, clock());
      continue;
    }
    if (!permitted() || currentConnection().state !== 'none') break;
    if (!await reserveUpload(clock(), permitted)) break;
    if (!permitted() || currentConnection().state !== 'none') break;
    const url = `${intakeUrl}/v1/report${item.test ? '?test=1' : ''}`;
    const abort = new AbortController();
    const untrack = trackUpload(abort);
    const timer = setTimeout(() => abort.abort(), UPLOAD_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        body,
        credentials: 'omit',
        signal: abort.signal,
      });
      if (!permitted()) break;
      if (response.status === 200 || response.status === 201) {
        await recordSent(item.sha256, clock());
        sent++;
      } else if (response.status === 410) {
        await recordGone(clock());
        break;
      } else if (response.status === 429 || response.status >= 500) {
        await recordRetry(item.sha256, clock());
        break;
      } else if (response.status >= 400 && response.status < 500) {
        await recordDropped(item.sha256, clock());
      } else {
        await recordRetry(item.sha256, clock());
        break;
      }
    } catch {
      if (permitted()) await recordRetry(item.sha256, clock());
      break;
    } finally {
      clearTimeout(timer);
      untrack();
    }
  }
  return sent;
}

/** Flushes the outbox on start-up, returning to foreground, and leaving the car's Wi-Fi. */
export function followCrashUploads(getCatalog: () => Catalog | undefined): () => void {
  const trigger = () => void flushOutbox(getCatalog());
  // Privacy migration/recovery also runs while disclosure is pending.
  void loadOutboxState().then(trigger, () => undefined);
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

/** Called only by the displayed disclosure's close action. */
export async function acknowledgeCrashNotice(): Promise<boolean> {
  setNoticePending(true);
  try {
    const saved = await markCrashNoticeSeen(CRASH_NOTICE_REVISION);
    if (!saved) await markCrashNoticeSeen(0);
    return saved;
  } finally { setNoticePending(false); }
}
