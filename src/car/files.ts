// SPDX-License-Identifier: MPL-2.0
/** An application's files on a car: read, sent from this phone, deleted (the phone asks first). */
import { CarLink } from '../../modules/car-link';
import { listFiles, removeFile, sendFile, unpackedFraction, type FileListing } from '../protocol/files';
import { followStatus, realWait } from '../protocol/actions';
import type { Status } from '../protocol/replies';
import { ProtocolError } from '../protocol/bytes';
import { CarError, LinkError, type Stop } from '../protocol/session';
import { updateActivity } from '../store/activity';
import type { CarRecord } from '../store/cars';
import { LibraryError } from '../store/library';
import { t, tn } from '../i18n';
import { describeStatus } from './messages';
import { act, onCarNetwork, reachWorker, stopFollowing } from './operations';

/** A file picked on the phone, in the app's cache, and the name the car stores it under;
 * `archive`: a .zip the application does not take as such, unpacked by the car (NBT Manager
 * 0.35.0, docs/files-bridge.md). */
export type PickedFile = { uri: string; name: string; archive?: boolean };

/** A .zip the application does not list: the car unpacks it into the files it takes. */
export const isArchiveFor = (name: string, extensions: string[]) =>
  /\.zip$/i.test(name) && !extensions.includes('zip');

/** The application's files; null when it takes none (or the car's manager has no files). */
export function loadFiles(car: CarRecord, app: string): Promise<FileListing | null | undefined> {
  return act(car.name, t('files.readTitle', { app }), t('common.joining'), (id, cancel) => onCarNetwork(car, async car => {
    const worker = await reachWorker(car, id, cancel);
    try {
      const listing = await listFiles(worker, app);
      return { value: listing, phase: 'done' as const, detail: tn('files.onCar', listing.count) };
    } catch (error) {
      if (!(error instanceof CarError && error.status === 404 && error.code === 'app')) throw error;
      return { value: null, phase: 'done' as const, detail: t('files.none') };
    }
  }, id));
}

/** Size and SHA-256, read on the phone before joining the car. */
async function measure(uri: string): Promise<{ size: number; sha256: string }> {
  try {
    const { size, sha256 } = await CarLink.inspect(uri, 0);
    return { size, sha256 };
  } catch {
    throw new LibraryError('unreadable');
  }
}

/**
 * Sends one file; `progress` follows its bytes. `stop` ends it at any point: before joining, while
 * joining (the join is abandoned), or mid-file (the car discards the part it received).
 */
export function uploadFile(car: CarRecord, app: string, picked: PickedFile, stop: Stop,
  progress?: (sent: number, total: number) => void,
  unpacking?: (fraction: number | undefined) => void): Promise<boolean | undefined> {
  let unbind: (() => void) | undefined;
  return act(car.name, t('files.sendTitle', { name: picked.name, app }), t('files.measuring'), async (id, cancel) => {
    if (stop.stopped) throw new LinkError('stopped');
    const file = await measure(picked.uri);
    updateActivity(id, { detail: t('common.joining') });
    return onCarNetwork(car, async car => {
      const worker = await reachWorker(car, id, cancel);
      if (stop.stopped) throw new LinkError('stopped');
      updateActivity(id, { detail: t('files.sending'), progress: 0, stage: 'transfer' });
      try {
        await sendFile(worker, app, picked.name, { uri: picked.uri, ...file }, (sent, total) => {
          updateActivity(id, { progress: total ? sent / total : 0 });
          progress?.(sent, total);
        }, stop);
      } catch (error) {
        // A manager before 0.35.0 takes no archive.
        if (picked.archive && error instanceof CarError && error.code === 'type') throw new ProtocolError('update-manager');
        throw error;
      }
      if (!picked.archive) return { value: true, phase: 'done' as const, detail: t('files.sent') };
      updateActivity(id, { detail: t('files.unpacking'), progress: undefined });
      unpacking?.(undefined);
      // NBT Manager 0.36.1 and later end the waiting message with how far it is.
      const onStatus = (status: Status) => {
        const fraction = unpackedFraction(status.message);
        if (status.state !== 'waiting' || fraction === undefined) return;
        updateActivity(id, { progress: fraction });
        unpacking?.(fraction);
      };
      const status = await followStatus(worker, { onStatus, cancel, wait: realWait }, 10 * 60_000);
      return status.state === 'installed' ? { value: true, phase: 'done' as const, detail: t('files.unpacked') }
        : { value: false, phase: 'failed' as const, detail: describeStatus(status) };
    }, id);
  }, id => { unbind = stop.bind(() => stopFollowing(id)); }).finally(() => unbind?.());
}

export function deleteFile(car: CarRecord, app: string, name: string): Promise<boolean | undefined> {
  return act(car.name, t('files.deleteTitle', { name, app }), t('common.joining'), (id, cancel) => onCarNetwork(car, async car => {
    await removeFile(await reachWorker(car, id, cancel), app, name);
    return { value: true, phase: 'done' as const, detail: t('files.deleted') };
  }, id));
}
