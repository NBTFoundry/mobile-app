// SPDX-License-Identifier: MPL-2.0
/** One list of applications from the three places that know about them: what the car runs,
 * the packages downloaded to this phone, and the online catalog. Each application appears once,
 * with its next step. No React here: tests use it. */
import { compareU64 } from '../protocol/bytes';
import { PERM } from '../protocol/permissions';
import { managerReads } from '../protocol/replies';
import type { CarRecord } from './cars';
import { releaseFor, type Catalog, type CatalogApp, type CatalogRelease, type Reads } from './catalog';
import { appLabel, newestFor, type LibraryEntry } from './library';

/** `get`: download the newer release; `install` and `update`: send the downloaded package to
 * the car; `none`: nothing to do. */
export type Step = 'get' | 'install' | 'update' | 'none';

export type AppItem = {
  id: string;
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
  /** The newest catalog release, newer than all of the above, that the car's NBT Manager cannot
   * read (a newer package format): shown greyed, waiting for NBT Manager's update. */
  needs?: CatalogRelease;
};

/** `betaOnly`: catalog applications left out because they have only betas and betas are off. */
export type AppList = { updates: AppItem[]; onCar: AppItem[]; more: AppItem[]; betaOnly: number };

const newer = (a: string, b: string | undefined) => b === undefined || compareU64(a, b) > 0;

/** What the car's NBT Manager reads: its own releases' formats and packages' (no car: any). */
export const carReads = (car: CarRecord | undefined): Reads => format => managerReads(car?.manager, format);

export function appItem(id: string, car: CarRecord | undefined, library: LibraryEntry[],
  catalog: Catalog | undefined, betas: boolean): AppItem {
  const manager = id === 'manager';
  const entry = catalog?.apps.find(a => a.id === id);
  // The newest release the car reads: an older manager is offered its own update first.
  const reads = carReads(car);
  const offered = entry && releaseFor(entry, betas, reads);
  const installed = manager ? car?.manager ?? undefined : car?.apps?.find(a => a.id === id);
  const onCar = !!car && (manager || !!installed);
  const held = newestFor(library, id);
  // A car that does not say which NBT Manager it runs is offered the newest release.
  const online = offered && newer(offered.sequence, installed?.sequence) && newer(offered.sequence, held?.info.sequence)
    ? offered : undefined;
  const send = held && newer(held.info.sequence, installed?.sequence);
  const step: Step = online ? 'get' : !car || !send ? 'none' : onCar ? 'update' : 'install';
  // NBT Manager's own newer formats come through its stepping-stone releases instead.
  const newest = entry && !manager ? releaseFor(entry, betas) : undefined;
  const needs = newest && !reads(newest.files[0]?.format)
    && [offered?.sequence, installed?.sequence, held?.info.sequence].every(s => newer(newest.sequence, s)) ? newest : undefined;
  return { id, entry, installed, onCar, held, online, step, needs, name: entry?.name ?? appLabel(id),
    target: step === 'get' ? online?.version : step === 'none' ? undefined : held?.info.version };
}

/** Updates first (NBT Manager's too), then what the car runs, then what can be added to it. */
export function appList(car: CarRecord | undefined, library: LibraryEntry[], catalog: Catalog | undefined,
  betas: boolean): AppList {
  const ids = [...new Set([
    'manager',
    ...(car?.apps ?? []).map(a => a.id),
    ...library.map(e => e.info.app),
    // Releases the car cannot read yet show too, greyed (`needs`).
    ...(catalog?.apps ?? []).filter(a => releaseFor(a, betas)).map(a => a.id),
  ])];
  const list: AppList = { updates: [], onCar: [], more: [],
    betaOnly: (catalog?.apps ?? []).filter(a => !ids.includes(a.id) && releaseFor(a, true)).length };
  for (const item of ids.map(id => appItem(id, car, library, catalog, betas))) {
    if (item.onCar && (item.step !== 'none' || item.needs)) list.updates.push(item);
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
export function versionsOf(item: AppItem, library: LibraryEntry[], betas: boolean): VersionItem[] {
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
  for (const entry of library.filter(e => e.info.app === item.id)) at(entry.info.sequence, entry.info.version).held = entry;
  if (item.installed) at(item.installed.sequence, item.installed.version).installed = true;
  return [...bySequence.values()].sort((a, b) => compareU64(b.sequence, a.sequence));
}
