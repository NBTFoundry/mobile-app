// SPDX-License-Identifier: MPL-2.0
/** Every phone action: join the car's Wi-Fi (or reuse it), act, record the outcome. */
import { Platform } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { changeAutostart, changeSetting, installPackage, listApps, pairPhone, readAutostart, readManager, readTheme,
  readSettings, realWait, removeApp, installRun, type Cancel, type Follow } from '../protocol/actions';
import { compareU64, ProtocolError } from '../protocol/bytes';
import { fileFormat } from '../protocol/packageHeader';
import { pairHosts, reachManager, reachManagerUsb, type OpeningEvent } from '../protocol/opening';
import { managerReads, type Autostart, type Setting, type Status } from '../protocol/replies';
import { CarError, CarSession, LinkError } from '../protocol/session';
import { keyId } from '../protocol/signing';
import type { WifiCode } from '../protocol/wifiCode';
import { startActivity, updateActivity, type ActivityPhase } from '../store/activity';
import { forgetCar, loadCars, newCarId, saveCar, rememberApps, type CarRecord } from '../store/cars';
import { appLabel, packageFile, type LibraryEntry } from '../store/library';
import { t, tn } from '../i18n';
import { readAppIcons } from './appIcons';
import { detectNewCrashes } from './crashes';
import { betweenPackages, installShare, sentShare } from './updateAllProgress';
import { describeBatch, describeError, describeManagerAccepted, describeOpening, describeStatus, managerRestarts } from './messages';
import { createKey, deviceSigner, nativeLink, removeKey } from './nativeLink';
import { releaseAfterInstall } from './networkHold';
import { busy, serialized, whenIdle } from './queue';
import { phoneName } from './phoneName';
import { onCarNetwork, interruptJoin, releaseCarWifi, reopenCable, sessions, currentCarIp } from './transport';
export { onCarNetwork, connectCar, releaseCarNetwork } from './transport';

const cancels = new Map<number, Cancel>();

/** Stops following an action on the phone; the car keeps its own state. */
export function stopFollowing(activityId: number): void {
  const cancel = cancels.get(activityId);
  if (cancel) { cancel.cancelled = true; CarLink.closeUsb?.(); }
}

/**
 * Runs an action with an activity entry, shown at once (also while it waits for the action
 * before it); failures become fixed messages. `first`: see queue.ts.
 */
export function act<T>(carName: string, title: string, detail: string,
  run: (id: number, cancel: Cancel) => Promise<{ value: T; phase: ActivityPhase; detail: string }>,
  onStarted?: (id: number) => void, first = false): Promise<T | undefined> {
  const id = startActivity(carName, title, busy() ? t('op.waitingBefore') : detail);
  onStarted?.(id);
  const result = serialized(async turn => {
    if (!turn.stillWanted()) {
      updateActivity(id, { phase: 'failed', detail: t('op.stoppedForPairing') });
      return undefined;
    }
    updateActivity(id, { detail });
    const cancel: Cancel = { cancelled: false };
    cancels.set(id, cancel);
    try {
      const result = await run(id, cancel);
      updateActivity(id, { phase: result.phase, detail: result.detail });
      return result.value;
    } catch (error) {
      updateActivity(id, { phase: 'failed', detail: describeError(error) });
      return undefined;
    } finally {
      cancels.delete(id);
    }
  }, first);
  if (first) interruptJoin();
  return result;
}

export const follow = (id: number, cancel: Cancel): Follow => ({
  cancel, wait: realWait,
  // The car checks or installs by itself; while it waits, the driver confirms at its screen.
  onStatus: status => updateActivity(id, { detail: describeStatus(status),
    stage: status.state === 'installing' || status.message === 'Checking the package' ? 'working' : 'confirm' }),
});

const phaseOf = (status: Status): ActivityPhase =>
  ['installed', 'removed', 'paired', 'key-added', 'key-removed'].includes(status.state) ? 'done'
    : status.state === 'failed' ? 'failed' : 'refused';

/** The worker if App Manager is open, else the door; both serve lists and settings. */
export async function anyListener(car: CarRecord): Promise<CarSession> {
  const { worker, door } = sessions(car);
  if (car.connection === 'usb') { await worker.probe(); return worker; }
  try {
    await worker.probe();
    return worker;
  } catch (error) {
    if (!(error instanceof LinkError)) throw error;
    await door.probe();
    return door;
  }
}

async function remember(car: CarRecord, session: CarSession): Promise<CarRecord> {
  const apps = await listApps(session);
  // The car's manager release; unread on a failure.
  const manager = await readManager(session).catch(() => undefined);
  // The theme its screen shows, which this app then takes; unread on a failure or an older manager.
  const theme = await readTheme(session).catch(() => undefined);
  const updated = await rememberApps(car.id, apps, manager, theme ?? undefined);
  if (!updated) throw new LinkError('cancelled');
  await readAppIcons(car.id, apps, session).catch(() => undefined);
  await detectNewCrashes(updated, session).catch(() => undefined);
  return updated;
}

/** `desk` is a debug-only workstation `ip` or `ip:port` (worker port; the door is the next one). */
export function pairCar(wifi: WifiCode, deskTarget?: string, onStarted?: (id: number) => void): Promise<CarRecord | undefined> {
  const [desk, deskPort = '8080'] = deskTarget ? deskTarget.split(':') : [];
  const name = phoneName();
  return act(wifi.ssid, t('pair.title'), t('common.joining'), async (id, cancel) => {
    const carId = newCarId();
    const alias = `car-${carId}`;
    const key = await createKey(alias);
    let paired = false;
    try {
      return await onCarNetwork({ ...wifi, desk }, async () => {
        updateActivity(id, { detail: t('op.asking') });
        const signer = deviceSigner(alias, keyId(key.publicKey));
        const candidates = desk ? [`127.0.0.1:${deskPort}`] : pairHosts(currentCarIp());
        let session: CarSession | undefined;
        for (const host of candidates) {
          const s = new CarSession(nativeLink, signer, host);
          try {
            await s.probe();
            session = s;
            break;
          } catch (error) {
            if (!(error instanceof LinkError)) throw error;
          }
        }
        if (!session) throw new LinkError('refused');
        const compare = t('op.compare');
        const result = await pairPhone(session, name, key.publicKey, digits => updateActivity(id, { digits, detail: compare, stage: 'confirm' }), {
          ...follow(id, cancel),
          onStatus: status => updateActivity(id, { detail: status.state === 'waiting' ? compare : describeStatus(status) }),
        }).catch(error => {
          // A refused proposal means the car's 60-second pairing window is not open.
          throw error instanceof CarError && error.status === 403 ? new CarError(403, 'pairing-closed') : error;
        });
        if ('state' in result) return { value: undefined, phase: phaseOf(result), detail: describeStatus(result) };
        const { cars } = await loadCars();
        for (const old of cars.filter(c => c.connection !== 'usb' && !!c.bssid && c.bssid === result.bssid)) {
          await forgetCar(old.id);
          await removeKey(old.keyAlias);
        }
        const car: CarRecord = { connection: 'wifi', id: carId, name: desk ? 'Desk car' : wifi.ssid, ssid: wifi.ssid,
          passphrase: wifi.passphrase, bssid: result.bssid, address: result.address, keyAlias: alias,
          keyId: signer.keyId, protection: key.protection, ...(desk ? { desk } : {}) };
        await saveCar(car, true);
        paired = true;
        const updated = await remember(car, session).catch(() => car);
        return { value: updated, phase: 'done' as const, detail: t('op.paired') };
      }, id);
    } finally {
      if (!paired) await removeKey(alias);
    }
  }, onStarted, true);
}

export function refreshApps(car: CarRecord): Promise<CarRecord | undefined> {
  return act(car.name, t('car.readApps'), t('common.joining'), async id =>
    onCarNetwork(car, async car => {
      const updated = await remember(car, await anyListener(car));
      return { value: updated, phase: 'done' as const, detail: tn('op.appsOnCar', updated.apps?.length ?? 0) };
    }, id));
}

/** An application's declared settings, and Start with the car (null: the car's manager has none). */
export type AppSettings = { settings: Setting[]; autostart: Autostart | null };

export function loadSettings(car: CarRecord, app: string): Promise<AppSettings | undefined> {
  return act(car.name, t('op.settingsOf', { app }), t('common.joining'), async id =>
    onCarNetwork(car, async car => {
      const session = await anyListener(car);
      const settings = await readSettings(session, app);
      const autostart = await readAutostart(session, app);
      return { value: { settings, autostart }, phase: 'done' as const, detail: tn('op.settingsRead', settings.length) };
    }, id));
}

export function applyAutostart(car: CarRecord, app: string, on: boolean): Promise<boolean | undefined> {
  return act(car.name, t(on ? 'op.autostartOn' : 'op.autostartOff', { app }), t('common.joining'), async id =>
    onCarNetwork(car, async car => {
      await changeAutostart(await anyListener(car), app, on);
      return { value: true, phase: 'done' as const, detail: t('op.applied', { app }) };
    }, id));
}

export function applySetting(car: CarRecord, app: string, setting: Setting, value: string): Promise<boolean | undefined> {
  return act(car.name, t('op.settingTitle', { label: setting.label, value }), t('common.joining'), async id =>
    onCarNetwork(car, async car => {
      await changeSetting(await anyListener(car), app, setting.key, value);
      return { value: true, phase: 'done' as const, detail: t('op.applied', { app }) };
    }, id));
}

/** The car shows an approved manager update for 3 s, then stages and starts it (on trial). */
const MANAGER_RESTART_MS = 8000;

/** The worker, once App Manager is open on the car: installs, removals and files need it. */
export function reachWorker(car: CarRecord, id: number, cancel: Cancel): Promise<CarSession> {
  const { worker, door } = sessions(car);
  // "Open App Manager on the car" is the driver's to do, like a confirmation.
  const onEvent = (e: OpeningEvent) => updateActivity(id, { detail: describeOpening(e),
    stage: e.kind === 'by-hand' ? 'confirm' : 'connect' });
  if (car.connection === 'usb') return reachManagerUsb(worker, () => reopenCable(car), onEvent, cancel, realWait);
  return reachManager(worker, door, onEvent, cancel, realWait);
}

/** Asks the car to open App Manager, without waiting for the driver to do it; whether it is open. */
export async function openManager(car: CarRecord): Promise<boolean> {
  const { worker, door } = sessions(car);
  try {
    if (car.connection === 'usb') {
      await reachManagerUsb(worker, () => reopenCable(car), () => undefined, { cancelled: false }, realWait, 0);
      return true;
    }
    await reachManager(worker, door, () => undefined, { cancelled: false }, realWait, 0);
    return true;
  } catch (error) {
    if (error instanceof LinkError) return false;
    throw error;
  }
}

export async function managerAction(car: CarRecord, id: number, cancel: Cancel,
  run: (worker: CarSession) => Promise<Status>) {
  const session = await reachWorker(car, id, cancel);
  const status = await run(session);
  const updated = await remember(car, session).catch(() => undefined);
  return { value: status, phase: phaseOf(status), detail: describeStatus(status), updated };
}

export function install(car: CarRecord, entry: LibraryEntry,
  onStarted?: (id: number) => void): Promise<Status | undefined> {
  const installed = car.apps?.find(a => a.id === entry.info.app);
  const manager = entry.info.app === 'manager';
  const older = !!installed && compareU64(entry.info.sequence, installed.sequence) < 0;
  const title = t(older ? 'op.goBackTitle' : installed || manager ? 'op.updateTitle' : 'op.installTitle',
    { app: appLabel(entry.info.app), version: entry.info.version });
  return act(car.name, title, t('common.joining'), (id, cancel) => onCarNetwork(car, async reachedCar => {
    const raw = await managerAction(reachedCar, id, cancel, async worker => {
      // A package the car's manager cannot read (NBTMGR2 on an older one): its update comes first.
      // Manager releases go as they are: the car says what it takes.
      const format = fileFormat(entry.info);
      if (!manager && format !== 'NBTMGR1'
        && !managerReads(await readManager(worker).catch(() => undefined), format)) {
        throw new ProtocolError('update-manager');
      }
      updateActivity(id, { detail: t('op.sending'), progress: 0, stage: 'transfer' });
      return installPackage(worker, { uri: packageFile(entry.sha256).uri, size: entry.size, sha256: entry.sha256 },
        (sent, total) => updateActivity(id, { progress: total ? sent / total : 0 }), follow(id, cancel));
    });
    const result = manager && raw.phase === 'done' ? await afterManagerUpdate(reachedCar, id, cancel, raw) : raw;
    if (result.phase === 'done'
      && releaseAfterInstall(Platform.OS, reachedCar.connection, reachedCar.desk, [entry.info.app], (result.updated ?? reachedCar).apps)) {
      whenIdle(releaseCarWifi);
    }
    return result;
  }, id), onStarted);
}

/** "Update all": every package in one action, with one approval on the car (`installRun`). */
export function installAll(car: CarRecord, entries: LibraryEntry[],
  onStarted?: (id: number) => void): Promise<Status | undefined> {
  const count = entries.length;
  const sizes = entries.map(entry => entry.size);
  const label = (index: number) => t('op.updateAllStep', { app: appLabel(entries[index]!.info.app),
    version: entries[index]!.info.version, index: index + 1, count });
  return act(car.name, t('op.updateAllTitle', { count }), t('common.joining'), (id, cancel) => onCarNetwork(car, async reachedCar => {
    const worker = await reachWorker(reachedCar, id, cancel);
    const followed = follow(id, cancel);
    // One bar for all: the bytes sent of every package, then the car's installs.
    let sending = 0;
    const outcomes = await installRun(worker,
      entries.map(entry => ({ uri: packageFile(entry.sha256).uri, size: entry.size, sha256: entry.sha256,
        app: entry.info.app })), {
        onStart: index => {
          sending = index;
          updateActivity(id, { detail: `${label(index)}\n${t('op.sending')}`, progress: sentShare(sizes, index, 0), stage: 'transfer' });
        },
        onProgress: sent => updateActivity(id, { progress: sentShare(sizes, sending, sent) }),
        onStatus: (index, status) => {
          if (betweenPackages(status, index, count)) { // checked or left out: the next one follows
            updateActivity(id, { detail: `${label(index)}\n${describeStatus(status)}`, progress: sentShare(sizes, index, sizes[index]!), stage: 'transfer' });
            return;
          }
          followed.onStatus(status);
          updateActivity(id, { detail: `${label(index)}\n${describeStatus(status)}`, progress: undefined });
        },
        onBatch: status => {
          followed.onStatus(status);
          updateActivity(id, { detail: describeBatch(status), progress: installShare(status) });
        },
      }, followed);
    const updated = await remember(reachedCar, worker).catch(() => undefined);
    const done = outcomes.filter(s => s.state === 'installed').length;
    const installedIds = entries.filter((_, index) => outcomes[index]?.state === 'installed').map(entry => entry.info.app);
    if (installedIds.length > 0
      && releaseAfterInstall(Platform.OS, reachedCar.connection, reachedCar.desk, installedIds, (updated ?? reachedCar).apps)) {
      whenIdle(releaseCarWifi);
    }
    const failed = outcomes.flatMap((s, index) => (s.state === 'failed' ? [appLabel(entries[index]!.info.app)] : []));
    const last = outcomes[outcomes.length - 1];
    const stopped = !!last && last.state !== 'installed' && last.state !== 'failed';
    const detail = done === count ? t('op.updateAllDone', { count })
      : `${t('op.updateAllPartial', { done, count })}${failed.length ? ` ${t('op.updateAllFailed', { apps: failed.join(', ') })}` : ''}`;
    return { value: last, phase: done === count ? 'done' as const : stopped ? 'refused' as const : 'failed' as const, detail };
  }, id), onStarted);
}

/** The car keeps an approved manager release: a manager from 0.5.2 starts it at once
 * ("… starts in a moment"), an older one at the next opening. Once it has restarted, the car's
 * release is read again, so that its pages do not offer the release it now runs. */
async function afterManagerUpdate<T extends { value: Status; phase: ActivityPhase; detail: string; updated?: CarRecord }>(
  car: CarRecord, id: number, cancel: Cancel, result: T): Promise<T> {
  const done = { ...result, detail: describeManagerAccepted(result.value) };
  if (!managerRestarts(result.value)) return done;
  updateActivity(id, { detail: t('op.managerRestarting') });
  await realWait(MANAGER_RESTART_MS);
  // Best effort, never a wait for the driver: the car's pages read it again at the next refresh.
  const updated = cancel.cancelled
    ? result.updated
    : await anyListener(car).then(session => remember(car, session)).catch(() => result.updated);
  return { ...done, updated };
}

export function uninstall(car: CarRecord, app: string): Promise<Status | undefined> {
  return act(car.name, t('op.uninstallTitle', { app }), t('common.joining'), (id, cancel) => onCarNetwork(car, car =>
    managerAction(car, id, cancel, worker => removeApp(worker, app, follow(id, cancel))), id));
}
