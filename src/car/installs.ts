// SPDX-License-Identifier: MPL-2.0
/** Installing on the car: one package, with its steps as the car's own screen shows them
 * (installSteps.ts), and "Update all". */
import { Platform } from 'react-native';
import { installPackage, installRun, NoPackage, readManager, realWait, StoppedFollowing, type Cancel } from '../protocol/actions';
import { compareU64, ProtocolError } from '../protocol/bytes';
import { fileFormat } from '../protocol/packageHeader';
import { otherUnit } from '../protocol/platform';
import { managerReads, type Status } from '../protocol/replies';
import { updateActivity, type ActivityPhase } from '../store/activity';
import type { CarRecord } from '../store/cars';
import { fetchFull } from '../store/downloads';
import { appLabel, heldFile, type LibraryEntry } from '../store/library';
import { readyFor } from '../store/patches';
import { t } from '../i18n';
import { placeAfter, sending, stageOf, startPlace } from './installSteps';
import { describeBatch, describeError, describeInstall, describeManagerAccepted, describeStatus, managerRestarts } from './messages';
import { releaseAfterInstall } from './networkHold';
import { act, anyListener, follow, managerAction, reachWorker, remember } from './operations';
import { whenIdle } from './queue';
import { onCarNetwork, releaseCarWifi } from './transport';
import { betweenPackages, installShare, sentShare } from './updateAllProgress';

/** The package of an entry the phone holds only a patch of, downloaded within the action. */
async function wholeOf(entry: LibraryEntry, id: number, cancel: Cancel, detail: (text: string) => string = text => text) {
  const shown = (fraction: number) => updateActivity(id, { stage: 'transfer', progress: fraction,
    detail: detail(t('store.downloading', { percent: Math.floor(fraction * 100) })) });
  shown(0);
  const full = await fetchFull(entry, shown);
  if (cancel.cancelled) throw new StoppedFollowing();
  return full;
}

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
  return act(car.name, title, t('common.joining'), (id, cancel) => sameUnit(car, [entry])
    // A patch this car cannot use: its package, before the car is joined.
    .then(() => (readyFor(entry, car) ? entry : wholeOf(entry, id, cancel))).then(held => onCarNetwork(car, async reachedCar => {
    const raw = await managerAction(reachedCar, id, cancel, async worker => {
      // A package the car's manager cannot read (NBTMGR2 on an older one): its update comes first.
      // Manager releases go as they are: the car says what it takes.
      const format = fileFormat(entry.info);
      const reads = held.patch || (!manager && format !== 'NBTMGR1') ? await readManager(worker).catch(() => reachedCar.manager) : undefined;
      if (!manager && format !== 'NBTMGR1' && !managerReads(reads, format)) throw new ProtocolError('update-manager');
      const send = () => {
        place = sending(place);
        updateActivity(id, { detail: t('op.sending'), progress: 0, stage: 'transfer', install: place });
      };
      const full = async () => {
        const whole = heldFile(await wholeOf(held, id, cancel));
        send();
        return whole;
      };
      // The car's NBT Manager may have gone back to one that takes no patches since it was read.
      const file = held.patch && !reads?.patches ? await full() : { ...heldFile(held), ...(held.patch ? { full } : {}) };
      send();
      return installPackage(worker, file,
        (sent, total) => updateActivity(id, { progress: total ? sent / total : 0 }), {
          ...follow(id, cancel),
          onStatus: status => {
            if (status.state === 'full') return; // the package follows its patch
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

/** "Update all": every package in one action, with one approval on the car (`installRun`). One the
 * car needs whole and the phone cannot download (no internet) is left out, the others go on. */
export function installAll(car: CarRecord, entries: LibraryEntry[],
  onStarted?: (id: number) => void): Promise<Status | undefined> {
  const count = entries.length;
  // One bar for all, by what is sent of each; a package sent in its patch's place takes its share.
  const sizes = entries.map(entry => entry.size);
  const label = (index: number) => t('op.updateAllStep', { app: appLabel(entries[index]!.info.app),
    version: entries[index]!.info.version, index: index + 1, count });
  return act(car.name, t('op.updateAllTitle', { count }), t('common.joining'), (id, cancel) => {
    /** Why packages could not be downloaded, by their place in `entries`. */
    const missing = new Map<number, unknown>();
    const whole = async (entry: LibraryEntry, index: number) => {
      try {
        return await wholeOf(entry, id, cancel, text => `${label(index)}\n${text}`);
      } catch (error) {
        if (cancel.cancelled) throw error;
        missing.set(index, error);
        sizes[index] = 0;
        throw new NoPackage(error);
      }
    };
    /** What `take` gives for each, without those that cannot be downloaded; an error when none is left. */
    const available = async <T, U>(items: { index: number; value: T }[], take: (value: T, index: number) => Promise<U>) => {
      const out: { index: number; value: U }[] = [];
      for (const { index, value } of items) {
        try {
          out.push({ index, value: await take(value, index) });
        } catch (error) { if (!(error instanceof NoPackage)) throw error; }
      }
      if (!out.length) throw [...missing.values()][0];
      return out;
    };
    return sameUnit(car, entries).then(() => available(entries.map((value, index) => ({ index, value })),
      async (entry, index) => (readyFor(entry, car) ? entry : whole(entry, index)))).then(held => onCarNetwork(car, async reachedCar => {
    const worker = await reachWorker(reachedCar, id, cancel);
    const patches = held.some(e => e.value.patch) && (await readManager(worker).catch(() => reachedCar.manager))?.patches;
    const followed = follow(id, cancel);
    let sending = 0;
    const start = (index: number) => {
      sending = index;
      updateActivity(id, { detail: `${label(index)}\n${t('op.sending')}`, progress: sentShare(sizes, index, 0), stage: 'transfer' });
    };
    const files = await available(held, async (entry, index) => {
      const full = async () => {
        const file = heldFile(await whole(entry, index));
        start(index);
        return file;
      };
      return { ...(entry.patch && !patches ? await full() : heldFile(entry)), app: entry.info.app,
        ...(entry.patch && patches ? { full } : {}) };
    });
    const ended = await installRun(worker, files.map(f => f.value), {
        onStart: at => start(files[at]!.index),
        onProgress: (sent, total) => updateActivity(id, { progress: sentShare(sizes, sending, total ? sent / total * sizes[sending]! : 0) }),
        onStatus: (at, status) => {
          if (status.state === 'full') return; // the package follows its patch
          const { index } = files[at]!;
          if (betweenPackages(status, at, files.length)) { // checked or left out: the next one follows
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
    if (missing.size === count) throw [...missing.values()][0];
    const outcomes: (Status | undefined)[] = entries.map((_, index) =>
      (missing.has(index) ? { state: 'failed', message: '' } : ended[files.findIndex(f => f.index === index)]));
    const updated = await remember(reachedCar, worker).catch(() => undefined);
    const done = outcomes.filter(s => s?.state === 'installed').length;
    const installedIds = entries.filter((_, index) => outcomes[index]?.state === 'installed').map(entry => entry.info.app);
    if (installedIds.length > 0
      && releaseAfterInstall(Platform.OS, reachedCar.connection, reachedCar.desk, installedIds, (updated ?? reachedCar).apps)) {
      whenIdle(releaseCarWifi);
    }
    const failed = outcomes.flatMap((s, index) => (s?.state === 'failed' ? [appLabel(entries[index]!.info.app)] : []));
    // Left at its review, or no answer: that is the action's end, whatever came of the others.
    const stopped = [...ended].reverse().find(s => s.state !== 'installed' && s.state !== 'failed');
    const why = [...missing.values()].slice(0, 1).map(error => ` ${describeError(error)}`).join('');
    const detail = done === count ? t('op.updateAllDone', { count })
      : `${t('op.updateAllPartial', { done, count })}${failed.length ? ` ${t('op.updateAllFailed', { apps: failed.join(', ') })}` : ''}${why}`;
    return { value: stopped ?? ended[ended.length - 1], phase: done === count ? 'done' as const : stopped ? 'refused' as const : 'failed' as const, detail };
    }, id));
  }, onStarted);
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
