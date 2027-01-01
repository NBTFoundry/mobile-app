// SPDX-License-Identifier: MPL-2.0
/**
 * The online catalog (NBTFoundry/NBTFoundry.github.io): applications and their signed releases on
 * GitHub, which the phone downloads into the library. Untrusted, bounded input: a file is only ever
 * fetched from its application's own GitHub releases, and the library and the car check it again.
 */
import { parseInstallerCores, type InstallerCore } from '../installer/core/catalog';
import { File, Paths } from 'expo-file-system';
import { compareU64, isHex, isU64 } from '../protocol/bytes';
import { EVO, ORIGINAL_NBT, PLATFORM_ID } from '../protocol/platform';
import { parsePropertyLine, type PackageProperty } from '../protocol/packageHeader';
import { parseCover, type AppCover } from './appCovers';
import { parseArtwork, type AppArtwork } from './appIcons';
import type { CarApp } from '../protocol/replies';

export const CATALOG_URL = 'https://nbtfoundry.github.io/catalog.json';
const CATALOG_MAX = 1024 * 1024;
const FILE_MAX = 200 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
/** Older than this, opening Get apps reads the catalog again. */
export const CATALOG_FRESH_MS = 10 * 60_000;

export type CatalogFile = { name: string; url: string; size: number; sha256: string; version: string;
  sequence: string;
  /** What reading it takes: `NBTMGR<n>` (a package) or `NBTRLS<n>` (a manager release); absent from
   * catalogs before it. */
  format?: string };
/** A patch of a release (`.nbtd`): downloaded and sent in place of its file to a car that runs the
 * version `from`; without it, to any (NBT Manager's whole release, compressed). */
export type CatalogDelta = { from?: string; url: string; size: number; sha256: string };
export type CatalogRelease = { artwork?: AppArtwork; version: string; sequence: string; prerelease: boolean; date?: number;
  page?: string; compat: string; bridge?: string; properties: PackageProperty[]; text: string[];
  /** The package's capabilities (`bridge-uses`, then `bridge-optional`); absent from NBT Manager's
   * releases and from catalogs before them. */
  uses?: string[];
  /** What is new, from the release's page: "### Heading", "- item" or a sentence per line. */
  notes: string[]; files: CatalogFile[];
  /** Its patches (store/patches.ts); absent when it has none and from catalogs before them. */
  deltas?: CatalogDelta[] };
export type CatalogApp = { id: string; name: string; summary: string; repo: string; license: string;
  category: string; artwork?: AppArtwork;
  /** What it is in a few words, when that says more than its name; its screenshot. Both optional:
   * the application's page in Discover shows them. */
  title?: string; cover?: AppCover;
  /** A community application's source repository (`owner/name`): its owner is its developer
   * (store/appMaker.ts). Absent from the others and from catalogs before it. */
  source?: string; releases: CatalogRelease[];
  /** The head unit its files run on: another's than NBT Evo's (absent) when from `platforms`. */
  platform?: string };
/** This app's newest build on Google Play: its version, version code and runtime (its native side). */
export type CatalogPhone = { version: string; build: number; runtime: string };
/** A newer Play build the catalog saw first at `seen` (ms) and holds back while it may be in review. */
export type CatalogPhoneNext = CatalogPhone & { seen: number };
export type Catalog = { generated: number; fetchedAt: number; crashIntake?: string; phone?: CatalogPhone;
  phoneNext?: CatalogPhoneNext;
  /** This app's newest iPhone build on TestFlight (its build number, not a Play version code). */
  installerCore?: InstallerCore[];
  ios?: CatalogPhone;
  /** NBT Evo's applications (phone apps before the original NBT read only these). */
  apps: CatalogApp[];
  /** Other head units' applications, by platform id (protocol/platform.ts); absent from catalogs
   * before them. */
  platforms?: Record<string, CatalogApp[]> };

const CRASH_INTAKE = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+functions\.fnc\.fr-par\.scw\.cloud$/;

/** Validates the catalog's crash intake URL: HTTPS under Scaleway fr-par functions only. */
export function parseCrashIntake(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 256) return undefined;
  const trimmed = value.replace(/\/$/, '');
  return CRASH_INTAKE.test(trimmed) ? trimmed : undefined;
}

const PHONE_VERSION = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

/** The catalog's `phone`, or undefined when absent or malformed (the rest of the catalog stays). */
export function parsePhone(value: unknown): CatalogPhone | undefined {
  const p = (value ?? {}) as Record<string, unknown>;
  const { version, build, runtime } = p;
  return typeof version === 'string' && PHONE_VERSION.test(version)
    && typeof build === 'number' && Number.isInteger(build) && build > 0 && build < 2 ** 31
    && typeof runtime === 'string' && runtime.length <= 40 && runtime.startsWith(`${version}-`)
    && /^[0-9a-f]{12}$/.test(runtime.slice(version.length + 1))
    ? { version, build, runtime } : undefined;
}

const SEEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** The catalog's `phoneNext` (a build with the time it was first seen), or undefined. */
export function parsePhoneNext(value: unknown): CatalogPhoneNext | undefined {
  const phone = parsePhone(value);
  const seen = (value as { seen?: unknown } | undefined)?.seen;
  const at = typeof seen === 'string' && SEEN.test(seen) ? Date.parse(seen) : NaN;
  return phone && Number.isFinite(at) ? { ...phone, seen: at } : undefined;
}

export class CatalogError extends Error {
  constructor(readonly code: 'offline' | 'bad-catalog' | 'download' | 'mismatch') {
    super(code);
    this.name = 'CatalogError';
  }
}

const PRINTABLE = /^[\x20-\x7e]*$/;
/** A line of release notes: any script, no control character. */
const NOTE_LINE = /^[^\x00-\x1f\x7f]{1,300}$/u;
const ID = /^[a-z0-9_-]{1,48}$/;
const VERSION = /^[A-Za-z0-9._-]{1,48}$/;
const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const FILE_NAME = /^[A-Za-z0-9._-]{1,80}\.nbtr?$/;
const CAP = /^[a-z][a-z0-9-]{0,23}$/;
const DELTAS_MAX = 40;
/** Releases of each application: the newest, and older ones to go back to. */
const RELEASES_MAX = 8;

const bad = (): never => {
  throw new CatalogError('bad-catalog');
};
const text = (value: unknown, max: number, min = 1): string =>
  typeof value === 'string' && value.length >= min && value.length <= max && PRINTABLE.test(value) ? value : bad();
const optional = <T>(value: unknown, read: (v: unknown) => T): T | undefined =>
  value === undefined || value === null ? undefined : read(value);
const time = (value: unknown): number => {
  const parsed = Date.parse(text(value, 40));
  return Number.isFinite(parsed) ? parsed : bad();
};
const list = (value: unknown, max: number): unknown[] => (Array.isArray(value) ? value.slice(0, max) : bad());

export function parseFile(raw: unknown, repo: string, app: string): CatalogFile {
  const f = (raw ?? {}) as Record<string, unknown>;
  const name = text(f.name, 90);
  const url = text(f.url, 300);
  // Only a release download of the application's own repository.
  const prefix = `https://github.com/${repo}/releases/download/`;
  if (!FILE_NAME.test(name) || !url.startsWith(prefix) || !url.endsWith(`/${name}`)
    || url.slice(prefix.length).split('/').length !== 2) bad();
  if (name.endsWith('.nbtr') !== (app === 'manager')) bad();
  const size = typeof f.size === 'number' && Number.isInteger(f.size) && f.size > 0 && f.size <= FILE_MAX ? f.size : bad();
  const sha256 = typeof f.sha256 === 'string' && isHex(f.sha256, 32) ? f.sha256 : bad();
  const version = text(f.version, 48);
  const sequence = text(f.sequence, 20);
  if (!VERSION.test(version) || !isU64(sequence)) bad();
  // A format this app does not know stays named: no car is taken to read it.
  const format = typeof f.format === 'string' && /^[A-Z]{3,8}[1-9]$/.test(f.format) ? f.format : undefined;
  return { name, url, size, sha256, version, sequence, ...(format ? { format } : {}) };
}

/** A release's patches, beside its file under its name; a malformed one is left out. */
function parseDeltas(raw: unknown, file: CatalogFile, app: string): CatalogDelta[] {
  return (Array.isArray(raw) ? raw.slice(0, DELTAS_MAX) : []).flatMap(item => {
    const { from, size, sha256 } = (item ?? {}) as Record<string, unknown>;
    if (from === undefined ? app !== 'manager' : typeof from !== 'string' || !VERSION.test(from)) return [];
    if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0 || size > FILE_MAX
      || typeof sha256 !== 'string' || !isHex(sha256, 32)) return [];
    const url = file.url.replace(/\.nbtr?$/, from === undefined ? '-whole.nbtd' : `-from-${from as string}.nbtd`);
    return [{ ...(from === undefined ? {} : { from: from as string }), url, size, sha256 }];
  });
}

function parseRelease(raw: unknown, repo: string, app: string): CatalogRelease {
  const r = (raw ?? {}) as Record<string, unknown>;
  const version = text(r.version, 48);
  const sequence = text(r.sequence, 20);
  if (!VERSION.test(version) || !isU64(sequence) || typeof r.prerelease !== 'boolean') bad();
  const files = list(r.files, 1).map(f => parseFile(f, repo, app));
  if (files.length !== 1) bad();
  const page = optional(r.page, v => text(v, 300));
  const deltas = parseDeltas(r.deltas, files[0]!, app);
  return {
    artwork: parseArtwork(r.icon, r.iconSha256),
    version, sequence, prerelease: r.prerelease as boolean, files,
    date: optional(r.date, time),
    page: page?.startsWith(`https://github.com/${repo}/`) ? page : undefined,
    compat: text(r.compat, 48),
    bridge: optional(r.bridge, v => text(v, 8)),
    properties: list(r.properties ?? [], 8).flatMap(p => {
      const { label, value } = (p ?? {}) as Record<string, unknown>;
      const parsed = typeof label === 'string' && typeof value === 'string' ? parsePropertyLine(`${label}|${value}`) : undefined;
      return parsed ? [parsed] : [];
    }),
    text: list(r.text ?? [], 20).filter((l): l is string => typeof l === 'string' && l.length <= 120 && PRINTABLE.test(l)),
    uses: optional(r.uses, v => list(v, 24).filter((c): c is string => typeof c === 'string' && CAP.test(c))),
    notes: list(r.notes ?? [], 24).filter((l): l is string => typeof l === 'string' && NOTE_LINE.test(l)),
    ...(deltas.length ? { deltas } : {}),
  };
}

export function parseCatalog(raw: unknown, fetchedAt: number): Catalog {
  const c = (raw ?? {}) as Record<string, unknown>;
  if (c.schema !== 1) bad();
  const apps = parseApps(list(c.apps, 100), EVO);
  const platforms = parsePlatforms(c.platforms);
  const crashIntake = parseCrashIntake(c.crashIntake);
  const phone = parsePhone(c.phone);
  const phoneNext = parsePhoneNext(c.phoneNext);
  const ios = parsePhone(c.ios);
  return { generated: time(c.generated), fetchedAt, ...(crashIntake ? { crashIntake } : {}), ...(phone ? { phone } : {}),
    ...(phoneNext ? { phoneNext } : {}), ...(ios ? { ios } : {}), ...(c.installerCore ? { installerCore: parseInstallerCores(c.installerCore) } : {}), apps,
    ...(platforms ? { platforms } : {}) };
}

/** One head unit's applications; a malformed one leaves the others listed. */
function parseApps(items: unknown[], platform: string): CatalogApp[] {
  const seen = new Set<string>();
  const apps: CatalogApp[] = [];
  for (const item of items) {
    try {
      const a = (item ?? {}) as Record<string, unknown>;
      const id = text(a.id, 48);
      const repo = text(a.repo, 140);
      if (!ID.test(id) || !REPO.test(repo) || seen.has(id)) bad();
      const releases = list(a.releases, RELEASES_MAX).map(r => parseRelease(r, repo, id));
      apps.push({ id, repo, releases, artwork: parseArtwork(a.icon, a.iconSha256), name: text(a.name, 40), summary: text(a.summary, 160),
        license: text(a.license, 80), category: text(a.category, 20),
        title: typeof a.title === 'string' && a.title.length > 0 && a.title.length <= 40 && PRINTABLE.test(a.title) ? a.title : undefined,
        cover: parseCover(a.cover, a.coverSha256),
        ...(typeof a.source === 'string' && REPO.test(a.source) ? { source: a.source } : {}),
        ...(platform !== EVO ? { platform } : {}) });
      seen.add(id);
    } catch (error) {
      if (!(error instanceof CatalogError)) throw error;
    }
  }
  return apps;
}

/** `platforms`: `{"<platform>": {"apps": [...]}}` for head units other than NBT Evo; one that is
 * malformed is left out, and so is the whole field when it is not an object. */
function parsePlatforms(raw: unknown): Record<string, CatalogApp[]> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, CatalogApp[]> = {};
  for (const [platform, value] of Object.entries(raw as Record<string, unknown>).slice(0, 8)) {
    const apps = (value as { apps?: unknown } | null)?.apps;
    if (platform === EVO || !PLATFORM_ID.test(platform) || !Array.isArray(apps)) continue;
    out[platform] = parseApps(apps.slice(0, 100), platform);
  }
  return out;
}

/** The applications for a head unit: NBT Evo's `apps`, another's from `platforms` (none when the
 * catalog lists none for it). */
export function catalogApps(catalog: Catalog | undefined, platform: string = EVO): CatalogApp[] {
  if (!catalog) return [];
  return platform === EVO ? catalog.apps : catalog.platforms?.[platform] ?? [];
}

/** An application's icon as the catalog has it: the one of the release with `sequence`, else its own. */
export function catalogArtwork(catalog: Catalog | undefined, id: string, platform: string, sequence: string): AppArtwork | undefined {
  const app = catalogApps(catalog, platform).find(a => a.id === id) ?? catalogApps(catalog).find(a => a.id === id);
  return app?.releases.find(r => r.sequence === sequence)?.artwork ?? app?.artwork;
}

/** The release to offer: the newest, or the newest stable one without betas. */
/** Whether what will take a file reads its format (`format` undefined: unknown, left to it). */
export type Reads = (format: string | undefined) => boolean;
const readsAny: Reads = () => true;

/** The newest release, among those whose file `reads` takes (a car's NBT Manager, the installer). */
export function releaseFor(app: CatalogApp, betas: boolean, reads: Reads = readsAny): CatalogRelease | undefined {
  return [...app.releases].filter(r => (betas || !r.prerelease) && reads(r.files[0]?.format))
    .sort((a, b) => compareU64(b.sequence, a.sequence))[0];
}

/** The oldest sensible NBT Manager for a head unit whose stable one lacks fixes it needs (NBT: the menu's,
 * 0.60.6; the installer core's `stable_from`): until one from there on is stable, the newest beta. */
const STABLE_FROM: Record<string, string> = { [ORIGINAL_NBT]: '60006' };

/** NBT Manager's release for a head unit, for a first install and for a car that runs it: an NBT on the
 * older stable one was told that nothing newer exists. */
export function managerFor(app: CatalogApp, betas: boolean, platform: string, reads: Reads = readsAny): CatalogRelease | undefined {
  const release = releaseFor(app, betas, reads);
  const from = STABLE_FROM[platform];
  const has = (r: CatalogRelease | undefined) => !!from && !!r && compareU64(r.sequence, from) >= 0;
  if (betas || !from || has(release)) return release;
  const beta = releaseFor(app, true, reads);
  return has(beta) ? beta : release;
}

/** A newer release than the car runs, online, for its head unit. */
export function onlineUpdate(catalog: Catalog | undefined, app: CarApp, betas: boolean,
  reads: Reads = readsAny, platform: string = EVO): CatalogRelease | undefined {
  const entry = catalogApps(catalog, platform).find(a => a.id === app.id);
  const release = entry && releaseFor(entry, betas, reads);
  return release && compareU64(release.sequence, app.sequence) > 0 ? release : undefined;
}

/** A catalog read longer ago does not say what is newest. */
export const CATALOG_CURRENT_MS = 24 * 3_600_000;

/** Whether the catalog can tell that nothing newer than `id`'s listed release exists for a head
 * unit: read within a day, and listing a release of it. */
export function listsNewest(catalog: Catalog | undefined, id: string, now: number, platform: string = EVO): boolean {
  return !!catalog && now - catalog.fetchedAt < CATALOG_CURRENT_MS
    && catalogApps(catalog, platform).some(a => a.id === id && a.releases.length > 0);
}

let latest: Catalog | undefined;

export const currentCatalog = (): Catalog | undefined => latest;
export function setLatestCatalog(catalog: Catalog | undefined): void {
  latest = catalog;
}

const cacheFile = () => new File(Paths.document, 'catalog.json');

/** The catalog read last time, if any. */
export async function loadCachedCatalog(): Promise<Catalog | undefined> {
  try {
    const file = cacheFile();
    if (!file.exists) return undefined;
    const stored = JSON.parse(await file.text()) as { fetchedAt?: unknown; catalog?: unknown };
    const catalog = parseCatalog(stored.catalog, typeof stored.fetchedAt === 'number' ? stored.fetchedAt : 0);
    latest = catalog;
    return catalog;
  } catch {
    return undefined;
  }
}

/** Reads the catalog over the phone's internet connection (not the car's Wi-Fi) and keeps it. */
export async function fetchCatalog(now = Date.now()): Promise<Catalog> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let body: string;
  try {
    // Pages lets clients keep the file 10 minutes: an unused query and no-store skip every cache.
    const response = await fetch(`${CATALOG_URL}?t=${now}`, {
      signal: abort.signal,
      headers: { Accept: 'application/json', 'Cache-Control': 'no-store' },
    });
    if (!response.ok) throw new CatalogError('offline');
    body = await response.text();
  } catch (error) {
    throw error instanceof CatalogError ? error : new CatalogError('offline');
  } finally {
    clearTimeout(timer);
  }
  if (body.length > CATALOG_MAX) throw new CatalogError('bad-catalog');
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    throw new CatalogError('bad-catalog');
  }
  const catalog = parseCatalog(raw, now);
  latest = catalog;
  try {
    await cacheFile().write(JSON.stringify({ fetchedAt: now, catalog: raw }));
  } catch {
    // Shown now; read again next time.
  }
  return catalog;
}
