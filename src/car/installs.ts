// SPDX-License-Identifier: MPL-2.0
/** Installing on the car: one package, with its steps as the car's own screen shows them
 * (installSteps.ts), and "Update all". */
import { Platform } from 'react-native';
import { installPackage, installRun, readManager, realWait, type Cancel } from '../protocol/actions';
import { compareU64, ProtocolError } from '../protocol/bytes';
import { fileFormat } from '../protocol/packageHeader';
import { otherUnit } from '../protocol/platform';
import { managerReads, type Status } from '../protocol/replies';
import { updateActivity, type ActivityPhase } from '../store/activity';
import type { CarRecord } from '../store/cars';
import { appLabel, packageFile, type LibraryEntry } from '../store/library';
import { t } from '../i18n';
import { placeAfter, sending, stageOf, startPlace } from './installSteps';
import { describeBatch, describeInstall, describeManagerAccepted, describeStatus, managerRestarts } from './messages';
import { releaseAfterInstall } from './networkHold';
import { act, anyListener, follow, managerAction, reachWorker, remember } from './operations';
import { whenIdle } from './queue';
import { onCarNetwork, releaseCarWifi } from './transport';
import { betweenPackages, installShare, sentShare } from './updateAllProgress';

/** The car shows an approved manager update for 3 s, then stages and starts it (on trial). */
const MANAGER_RESTART_MS = 8000;

export function install(car: CarRecord, entry: LibraryEntry,
  onStarted?: (id: number) => void): Promise<Status | undefined> {
  const installed = car.apps?.find(a => a.id === entry.info.app);
  const manager = entry.info.app === 'manager';
  const older = !!installed && compareU64(entry.info.sequence, installed.sequence) < 0;
  const title = t(older ? 'op.goBackTitle' : installed || manager ? 'op.updateTitle' : 'op.installTitle',
    { app: appLabel(entry.info.app), version: entry.info.version });
  // The steps the car's screen shows for it; the car's replies move along them.
  let place = startPlace(manager ? 'manager' : installed ? 'update' : 'new');
  return act(car.name, title, t('common.joining'), (id, cancel) => sameUnit(car, [entry]).then(() => onCarNetwork(car, async reachedCar => {
    const raw = await managerAction(reachedCar, id, cancel, async worker => {
      // A package the car's manager cannot read (NBTMGR2 on an older one): its update comes first.
      // Manager releases go as they are: the car says what it takes.
      const format = fileFormat(entry.info);
      if (!manager && format !== 'NBTMGR1'
        && !managerReads(await readManager(worker).catch(() => undefined), format)) {
        throw new ProtocolError('update-manager');
      }
      place = sending(place);
      updateActivity(id, { detail: t('op.sending'), progress: 0, stage: 'transfer', install: place });
      return installPackage(worker, { uri: packageFile(entry.sha256).uri, size: entry.size, sha256: entry.sha256 },
        (sent, total) => updateActivity(id, { progress: total ? sent / total : 0 }), {
          ...follow(id, cancel),
          onStatus: status => {
            place = placeAfter(place, status);
            updateActivity(id, { detail: describeInstall(status, place), stage: stageOf(place), install: place });
          },
        });
    });
    const result = manager && raw.phase === 'done' ? await afterManagerUpdate(reachedCar, id, cancel, raw) : raw;
    if (result.phase === 'done'
      && releaseAfterInstall(Platform.OS, reachedCar.connection, reachedCar.desk, [entry.info.app], (result.updated ?? reachedCar).apps)) {
      whenIdle(releaseCarWifi);
    }
    return result;
  }, id)), id => {
    updateActivity(id, { install: place });
    onStarted?.(id);
  });
}

/** "Update all": every package in one action, with one approval on the car (`installRun`). */
export function installAll(car: CarRecord, entries: LibraryEntry[],
  onStarted?: (id: number) => void): Promise<Status | undefined> {
  const count = entries.length;
  const sizes = entries.map(entry => entry.size);
  const label = (index: number) => t('op.updateAllStep', { app: appLabel(entries[index]!.info.app),
    version: entries[index]!.info.version, index: index + 1, count });
  return act(car.name, t('op.updateAllTitle', { count }), t('common.joining'), (id, cancel) => sameUnit(car, entries).then(() => onCarNetwork(car, async reachedCar => {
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
  }, id)), onStarted);
}

/** A file for another head unit than the car's goes nowhere: refused before the car is joined
 * (the car would refuse it too). */
async function sameUnit(car: CarRecord, entries: LibraryEntry[]): Promise<void> {
  const other = otherUnit(car, entries.map(entry => entry.info));
  if (other) throw new ProtocolError(other);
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
