// SPDX-License-Identifier: MPL-2.0
/** One list of applications from the three places that know about them: what the car runs,
 * the packages downloaded to this phone, and the online catalog. Each application appears once,
 * with its next step. Only files for the car's head unit count (NBT Evo's without a car). No React
 * here: tests use it. */
import { compareU64 } from '../protocol/bytes';
import { PERM } from '../protocol/permissions';
import { fileFormat } from '../protocol/packageHeader';
import { carPlatform, runsOn } from '../protocol/platform';
import { managerReads } from '../protocol/replies';
import type { CarRecord } from './cars';
import { catalogApps, managerFor, releaseFor, type Catalog, type CatalogApp, type CatalogRelease, type Reads } from './catalog';
import { carIconKey, type AppArtwork } from './appIcons';
import { appLabel, newestFor, type LibraryEntry } from './library';
import { readyFor } from './patches';

/** `get`: download the newer release; `install` and `update`: send the downloaded package to
 * the car; `none`: nothing to do. */
export type Step = 'get' | 'install' | 'update' | 'none';

export type AppItem = {
  id: string;
  /** The head unit it is listed for (protocol/platform.ts). */
  unit: string;
  artwork?: AppArtwork;
  iconKey?: string;
  /** The catalog's name, else the application id. */
  name: string;
  entry?: CatalogApp;
  /** What the car runs; NBT Manager's is unknown on a car that does not say. */
  installed?: { version: string; sequence: string };
  /** On the selected car: installed, or NBT Manager itself. */
  onCar: boolean;
  /** The newest package of it on this phone. */
  held?: LibraryEntry;
  /** The catalog's release, when newer than the car's and the phone's. */
  online?: CatalogRelease;
  step: Step;
  /** The version `step` leads to. */
  target?: string;
  /** A newer version that cannot be taken yet (`step` is then `none`): shown greyed. */
  wait?: Wait;
};

/** Why a version of an application cannot be taken yet: no car paired, the version of the car's
 * NBT Manager not read yet (it says which packages it reads), or a package format newer than it
 * reads. NBT Manager's own releases never wait. */
export type WaitReason = 'pair' | 'read' | 'manager';
export type Wait = { reason: WaitReason; version: string; sequence: string; format?: string; prerelease?: boolean };

/** `betaOnly`: catalog applications left out because they have only betas and betas are off. */
export type AppList = { updates: AppItem[]; onCar: AppItem[]; more: AppItem[]; betaOnly: number };

const newer = (a: string, b: string | undefined) => b === undefined || compareU64(a, b) > 0;

/** What the car's NBT Manager reads: its own releases' formats and packages' (no car: any). */
export const carReads = (car: CarRecord | undefined): Reads => format => managerReads(car?.manager, format);

/** Why one version of an application cannot be taken yet: downloaded from the catalog
 * (`download`), or sent to the car. */
export function waitFor(id: string, car: CarRecord | undefined, format: string | undefined,
  download: boolean): WaitReason | undefined {
  if (id === 'manager') return undefined;
  if (download && (!car || car.manager === undefined)) return car ? 'read' : 'pair';
  return car && !carReads(car)(format) ? 'manager' : undefined;
}

export function appItem(id: string, car: CarRecord | undefined, library: LibraryEntry[],
  catalog: Catalog | undefined, betas: boolean): AppItem {
  const manager = id === 'manager';
  const unit = carPlatform(car);
  const entry = catalogApps(catalog, unit).find(a => a.id === id);
  const reads = carReads(car);
  // The newest release the car reads: an older manager is offered its own update first.
  const releaseOf = (app: CatalogApp, read?: Reads) => manager ? managerFor(app, betas, unit, read) : releaseFor(app, betas, read);
  const offered = entry && releaseOf(entry, reads);
  const installed = manager ? car?.manager ?? undefined : car?.apps?.find(a => a.id === id);
  const onCar = !!car && (manager || !!installed);
  const held = newestFor(library, id, unit);
  // Its own releases, the car's NBT Manager judges itself.
  // A patch for another car, or one this car refused: the catalog's file again when it has it.
  const sendable = held && !waitFor(id, car, fileFormat(held.info), false)
    && (readyFor(held, car) || offered?.sequence !== held.info.sequence) ? held : undefined;
  // A car that does not say which NBT Manager it runs is offered the newest release.
  const online = offered && newer(offered.sequence, installed?.sequence) && newer(offered.sequence, sendable?.info.sequence)
    ? offered : undefined;
  const send = sendable && newer(sendable.info.sequence, installed?.sequence);
  // Applications download once the car's NBT Manager is known.
  const early = online && waitFor(id, car, online.files[0]?.format, true);
  const step: Step = online && !early ? 'get' : !car || !send ? 'none' : onCar ? 'update' : 'install';
  // The newest version the car's NBT Manager cannot read, from the catalog or this phone.
  const newest = entry && releaseOf(entry);
  const unread = [
    ...(newest ? [{ version: newest.version, sequence: newest.sequence, format: newest.files[0]?.format,
      prerelease: newest.prerelease }] : []),
    ...(held ? [{ version: held.info.version, sequence: held.info.sequence, format: fileFormat(held.info) }] : []),
  ].filter(v => waitFor(id, car, v.format, false)).sort((a, b) => compareU64(b.sequence, a.sequence))[0];
  const wait: Wait | undefined = step !== 'none' ? undefined : early && online
    ? { reason: early, version: online.version, sequence: online.sequence, format: online.files[0]?.format,
      prerelease: online.prerelease }
    : unread && [offered?.sequence, installed?.sequence, sendable?.info.sequence]
      .every(s => newer(unread.sequence, s)) ? { reason: 'manager', ...unread } : undefined;
  const matching = entry?.releases.find(r => r.sequence === installed?.sequence);
  const artwork = installed ? matching?.artwork : offered?.artwork ?? entry?.artwork;
  const iconKey = car && installed ? carIconKey(car.id, id, installed.sequence) : held?.sha256;
  return { id, unit, artwork, iconKey, entry, installed, onCar, held, online, step, wait, name: entry?.name ?? held?.info.displayName ?? appLabel(id),
    target: step === 'get' ? online?.version : step === 'none' ? undefined : sendable?.info.version };
}

/** Updates first (NBT Manager's too), then what the car runs, then what can be added to it. */
export function appList(car: CarRecord | undefined, library: LibraryEntry[], catalog: Catalog | undefined,
  betas: boolean): AppList {
  const unit = carPlatform(car);
  const listed = catalogApps(catalog, unit);
  const ids = [...new Set([
    'manager',
    ...(car?.apps ?? []).map(a => a.id),
    ...library.filter(e => runsOn(e.info, unit)).map(e => e.info.app),
    // Releases that cannot be taken yet show too, greyed (`wait`).
    ...listed.filter(a => releaseFor(a, betas)).map(a => a.id),
  ])];
  const list: AppList = { updates: [], onCar: [], more: [],
    betaOnly: listed.filter(a => !ids.includes(a.id) && releaseFor(a, true)).length };
  for (const item of ids.map(id => appItem(id, car, library, catalog, betas))) {
    if (item.onCar && (item.step !== 'none' || item.wait)) list.updates.push(item);
    // NBT Manager is the car's own: it shows here only with an update, else on the Car tab.
    else if (item.id === 'manager') continue;
    else if (item.onCar) list.onCar.push(item);
    else list.more.push(item);
  }
  // What is already downloaded comes first among what the car lacks.
  list.more.sort((a, b) => Number(!!b.held) - Number(!!a.held));
  return list;
}

/** Whether the application takes files (capability `files`): what the phone knows of the version
 * the car runs (a package on this phone, a catalog release), else of the newest it knows;
 * undefined when nothing says. */
export function takesFiles(item: AppItem, library: LibraryEntry[]): boolean | undefined {
  const known = [
    ...library.filter(e => e.info.app === item.id && e.info.permissions !== undefined)
      .map(e => ({ sequence: e.info.sequence, files: Boolean(e.info.permissions! & PERM.files) })),
    ...(item.entry?.releases ?? []).flatMap(r => (r.uses ? [{ sequence: r.sequence, files: r.uses.includes('files') }] : [])),
  ].sort((a, b) => compareU64(b.sequence, a.sequence));
  return (known.find(k => k.sequence === item.installed?.sequence) ?? known[0])?.files;
}

/** A version of an application: in the catalog, on this phone, on the car, or several of them. */
export type VersionItem = {
  version: string;
  sequence: string;
  release?: CatalogRelease;
  held?: LibraryEntry;
  installed: boolean;
};

/** Every version the phone can name, newest first: the catalog's (betas when chosen, and the one
 * the car runs), the packages on this phone, and the car's. */
export function versionsOf(item: AppItem, library: LibraryEntry[], betas: boolean, car?: CarRecord): VersionItem[] {
  const bySequence = new Map<string, VersionItem>();
  const at = (sequence: string, version: string) => {
    const found = bySequence.get(sequence) ?? { version, sequence, installed: false };
    bySequence.set(sequence, found);
    return found;
  };
  const installed = item.installed?.sequence;
  for (const release of item.entry?.releases ?? []) {
    if (betas || !release.prerelease || release.sequence === installed) at(release.sequence, release.version).release = release;
  }
  for (const entry of library.filter(e => e.info.app === item.id && runsOn(e.info, item.unit))) {
    const version = at(entry.info.sequence, entry.info.version);
    if (readyFor(entry, car) || !version.release) version.held = entry;
  }
  if (item.installed) at(item.installed.sequence, item.installed.version).installed = true;
  return [...bySequence.values()].sort((a, b) => compareU64(b.sequence, a.sequence));
}
