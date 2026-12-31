// SPDX-License-Identifier: MPL-2.0
/** The online catalog: bounded parsing, the release offered, downloads checked against it. */
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { CATALOG_CURRENT_MS, CATALOG_URL, CatalogError, catalogApps, catalogArtwork, fetchCatalog, listsNewest, onlineUpdate, parseCatalog, releaseFor, type CatalogApp } from '../src/store/catalog';
import { downloadRelease } from '../src/store/download';

const files = new Map<string, string>();
const downloads: string[] = [];
let served = new Map<string, string>();
jest.mock('expo-file-system', () => {
  const join = (parent: { uri: string } | string, name: string) =>
    `${typeof parent === 'string' ? parent : parent.uri}/${name}`;
  class Directory {
    uri: string;
    constructor(parent: { uri: string } | string, name: string) { this.uri = join(parent, name); }
    get exists() { return true; }
    create() {}
  }
  class File {
    uri: string;
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = name === undefined ? String(parent) : join(parent, name);
    }
    get exists() { return files.has(this.uri); }
    delete() { files.delete(this.uri); }
    async text() { return files.get(this.uri) ?? ''; }
    async write(text: string) { files.set(this.uri, text); }
    async move(target: File) {
      files.set(target.uri, files.get(this.uri) ?? '');
      files.delete(this.uri);
    }
    static async downloadFileAsync(url: string, target: File, options: { onProgress?: (p: { bytesWritten: number }) => void }) {
      downloads.push(url);
      const content = served.get(url);
      if (content === undefined) throw new Error('404');
      options.onProgress?.({ bytesWritten: content.length });
      files.set(target.uri, content);
      return target;
    }
  }
  return { Directory, File, Paths: { document: 'doc:', cache: 'cache:' } };
});
/** A test package's content is its manifest: "<app> <version> <sequence> [<platform> [runner]]". */
jest.mock('../modules/car-link', () => ({
  CarLink: {
    inspect: async (uri: string) => {
      const content = files.get(uri) ?? '';
      const sha256 = jest.requireActual('crypto').createHash('sha256').update(content).digest('hex');
      return { size: content.length, sha256, head: Buffer.from(content).toString('hex') };
    },
  },
}));
jest.mock('../src/protocol/packageHeader', () => ({
  ...jest.requireActual('../src/protocol/packageHeader'),
  HEAD_READ: 64,
  parsePackageHead: (head: Uint8Array) => {
    const [app, version, sequence, platform, runner] = Buffer.from(head).toString().split(' ');
    return { app, version, sequence, compat: '', payloadSize: 0, payloadSha256: '', settings: [], ...(platform ? { platform } : {}),
      ...(runner ? { runner: true } : {}) };
  },
}));


const real = JSON.parse(readFileSync(join(__dirname, 'fixtures/catalog.json'), 'utf8')) as { apps: Record<string, unknown>[] };
const sha = (text: string) => createHash('sha256').update(text).digest('hex');

function app(id: string, releases: { version: string; sequence: string; prerelease?: boolean; content?: string;
  format?: unknown }[]) {
  return {
    id, name: id, summary: 's', repo: `NBTFoundry/nf-${id}`, license: 'MPL-2.0', category: 'game',
    releases: releases.map(r => {
      const content = r.content ?? `${id} ${r.version} ${r.sequence}`;
      const name = `${id}-${r.version}.nbt`;
      return { version: r.version, sequence: r.sequence, prerelease: !!r.prerelease, compat: 'x',
        files: [{ name, url: `https://github.com/NBTFoundry/nf-${id}/releases/download/v${r.version}/${name}`,
          size: content.length, sha256: sha(content), version: r.version, sequence: r.sequence,
          ...(r.format !== undefined ? { format: r.format } : {}) }] };
    }),
  };
}
const catalogOf = (...apps: unknown[]) => parseCatalog({ schema: 1, generated: '2026-11-23T09:00:00Z', apps }, 1);

beforeEach(() => {
  files.clear();
  downloads.length = 0;
  served = new Map();
});

it('reads the published catalog', () => {
  const catalog = parseCatalog(real, 5);
  expect(catalog.apps.map(a => a.id)).toEqual(expect.arrayContaining(['manager', 'doom']));
  const manager = catalog.apps.find(a => a.id === 'manager')!;
  expect(manager.releases[0]!.files.map(f => f.name)).toEqual(['nbt-manager-0.17.1.nbtr']);
  expect(manager.releases[0]!.notes[0]).toBe('### New');
  // Older releases to go back to, and what each application uses.
  expect(manager.releases.length).toBeGreaterThan(2);
  expect(catalog.apps.find(a => a.id === 'gauges')!.releases[0]!.uses).toContain('files');
  expect(catalog.apps.find(a => a.id === 'android-auto')!.releases[0]!.uses).not.toContain('files');
  expect(catalog.fetchedAt).toBe(5);
});

it('keeps the plain lines of a release\'s notes and drops the others', () => {
  const entry = app('doom', [{ version: '1.0.0', sequence: '1000000' }]) as { releases: Record<string, unknown>[] };
  entry.releases[0]!.notes = ['### New', '- Settings \u203a Theme', 'tab\there', '', 7, 'x'.repeat(301),
    ...Array.from({ length: 30 }, (_, i) => `- item ${i}`)];
  const notes = catalogOf(entry).apps[0]!.releases[0]!.notes;
  expect(notes.slice(0, 3)).toEqual(['### New', '- Settings \u203a Theme', '- item 0']);
  expect(notes.length).toBe(20);
  expect(catalogOf(app('doom', [{ version: '1.0.0', sequence: '1000000' }])).apps[0]!.releases[0]!.notes).toEqual([]);
});

it('reads older releases to go back to, and each release\'s capabilities', () => {
  const releases = Array.from({ length: 10 }, (_, i) => ({ version: `1.0.${9 - i}`, sequence: `${1000009 - i}` }));
  const entry = app('doom', releases) as { releases: Record<string, unknown>[] };
  entry.releases[0]!.uses = ['show', 'files', 'Bad', 7];
  entry.releases[1]!.uses = null;
  const parsed = catalogOf(entry).apps[0]!.releases;
  expect(parsed.map(r => r.version)).toEqual(releases.slice(0, 8).map(r => r.version));
  expect(parsed.slice(0, 3).map(r => r.uses)).toEqual([['show', 'files'], undefined, undefined]);
});

it('fetches the catalog past every cache', async () => {
  const fetched = jest.fn(async () => ({ ok: true, text: async () => JSON.stringify(real) }));
  const saved = global.fetch;
  global.fetch = fetched as unknown as typeof fetch;
  try {
    expect((await fetchCatalog(7)).fetchedAt).toBe(7);
  } finally {
    global.fetch = saved;
  }
  const [url, init] = fetched.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe(`${CATALOG_URL}?t=7`);
  expect(init.headers).toMatchObject({ 'Cache-Control': 'no-store' });
});

it('refuses another schema and leaves out a malformed application', () => {
  expect(() => parseCatalog({ ...real, schema: 2 }, 0)).toThrow(CatalogError);
  const elsewhere = app('doom', [{ version: '1.0.0', sequence: '1000000' }]);
  elsewhere.releases[0]!.files[0]!.url = 'https://example.com/doom-1.0.0.nbt';
  const otherRepo = app('snes9x', [{ version: '1.0.0', sequence: '1000000' }]);
  otherRepo.releases[0]!.files[0]!.url = 'https://github.com/someone/else/releases/download/v1.0.0/snes9x-1.0.0.nbt';
  const catalog = catalogOf(elsewhere, otherRepo, app('gauges', [{ version: '1.0.0', sequence: '1000000' }]));
  expect(catalog.apps.map(a => a.id)).toEqual(['gauges']);
});

it('reads an application\'s title and screenshot, and leaves out those it cannot trust', () => {
  const digest = 'c'.repeat(64);
  const app = (extra: object) => catalogOf({ id: 'doom', repo: 'NBTFoundry/nf-doom', name: 'Doom', summary: 'A game.', license: 'GPL',
    category: 'game', releases: [], ...extra }).apps[0]!;
  expect(app({ title: 'The 1993 shooter', cover: 'screens/doom.webp', coverSha256: digest })).toMatchObject({
    title: 'The 1993 shooter', cover: { uri: 'https://nbtfoundry.github.io/screens/doom.webp', sha256: digest } });
  // No digest, another folder, another site, a PNG: no screenshot, and the application stays.
  for (const extra of [{ cover: 'screens/doom.webp' }, { cover: 'icons/doom.webp', coverSha256: digest },
    { cover: 'https://evil.test/screens/doom.webp', coverSha256: digest }, { cover: 'screens/doom.png', coverSha256: digest },
    { cover: 'screens/../doom.webp', coverSha256: digest }, { title: 'x'.repeat(41) }, { title: 7 }, { title: null, cover: null }]) {
    expect(app(extra)).toMatchObject({ id: 'doom' });
    expect([app(extra).cover, app(extra).title]).toEqual([undefined, undefined]);
  }
});

it('reads a community application\'s source repository, and leaves out one it cannot trust', () => {
  const app = (extra: object) => catalogOf({ id: 'mdeck-shift', repo: 'NBTFoundry/community-apps', name: 'MDeck Shift',
    summary: 'Shift lights.', license: 'MPL-2.0', category: 'tool', releases: [], ...extra }).apps[0]!;
  expect(app({ source: 'mohamaddude1/mdeck-shift' }).source).toBe('mohamaddude1/mdeck-shift');
  // A catalog before the field, or a value that is no GitHub repository: listed without it.
  for (const extra of [{}, { source: null }, { source: 7 }, { source: 'https://evil.test/x' }, { source: 'owner' },
    { source: 'a/b/c' }, { source: `${'o'.repeat(40)}/name` }, { source: 'owner/name\n' }]) {
    expect(app(extra)).toMatchObject({ id: 'mdeck-shift' });
    expect(app(extra).source).toBeUndefined();
  }
});

it('accepts crashIntake only under HTTPS on Scaleway fr-par functions', () => {
  const base = { schema: 1, generated: '2026-11-23T09:00:00Z', apps: [] };
  expect(parseCatalog({ ...base, crashIntake: 'https://crash-intake-abc.functions.fnc.fr-par.scw.cloud' }, 1).crashIntake)
    .toBe('https://crash-intake-abc.functions.fnc.fr-par.scw.cloud');
  for (const badUrl of [
    'http://crash-intake.functions.fnc.fr-par.scw.cloud',
    'https://evil.example.com/v1/report',
    'https://crash.functions.fnc.nl-ams.scw.cloud',
    'https://crash.functions.fnc.fr-par.scw.cloud/extra',
    'https://crash.functions.fnc.fr-par.scw.cloud?x=1',
    123,
  ]) {
    expect(parseCatalog({ ...base, crashIntake: badUrl }, 1).crashIntake).toBeUndefined();
  }
});

it('says what is newest only from a catalog read within a day that lists the application', () => {
  const catalog = catalogOf(app('doom', [{ version: '1.0.0', sequence: '1000000' }]), app('gauges', []));
  expect(listsNewest(catalog, 'doom', catalog.fetchedAt + CATALOG_CURRENT_MS - 1)).toBe(true);
  expect(listsNewest(catalog, 'doom', catalog.fetchedAt + CATALOG_CURRENT_MS)).toBe(false);
  expect(listsNewest(catalog, 'gauges', catalog.fetchedAt)).toBe(false);
  expect(listsNewest(catalog, 'snes9x', catalog.fetchedAt)).toBe(false);
  expect(listsNewest(undefined, 'doom', 0)).toBe(false);
});

it('offers the newest stable release, or the newest with betas', () => {
  const entry = catalogOf(app('doom', [{ version: '1.1.0', sequence: '1001000', prerelease: true },
    { version: '1.0.2', sequence: '1000002' }])).apps[0]!;
  expect(releaseFor(entry, false)?.version).toBe('1.0.2');
  expect(releaseFor(entry, true)?.version).toBe('1.1.0');
  const catalog = catalogOf(entry);
  const car = { id: 'doom', version: '1.0.2', sequence: '1000002', running: false };
  expect(onlineUpdate(catalog, car, false)).toBeUndefined();
  expect(onlineUpdate(catalog, car, true)?.version).toBe('1.1.0');
});

it('names each file\'s format and offers the newest release the car reads', () => {
  const entry = catalogOf(app('doom', [{ version: '1.0.3', sequence: '1000003', format: 'NBTMGR2' },
    { version: '1.0.2', sequence: '1000002', format: 'NBTMGR1' }, { version: '1.0.1', sequence: '1000001', format: 7 },
    { version: '1.0.0', sequence: '1000000', format: 'nbtmgr1' }])).apps[0]!;
  expect(entry.releases.map(r => r.files[0]!.format)).toEqual(['NBTMGR2', 'NBTMGR1', undefined, undefined]);
  expect(releaseFor(entry, false)?.version).toBe('1.0.3');
  expect(releaseFor(entry, false, f => f !== 'NBTMGR2')?.version).toBe('1.0.2');
  const car = { id: 'doom', version: '1.0.2', sequence: '1000002', running: false };
  expect(onlineUpdate(catalogOf(entry), car, false, f => f !== 'NBTMGR2')).toBeUndefined();
});

it('downloads a release into the library', async () => {
  const entry: CatalogApp = catalogOf(app('doom', [{ version: '1.0.2', sequence: '1000002' }])).apps[0]!;
  const file = entry.releases[0]!.files[0]!;
  served.set(file.url, 'doom 1.0.2 1000002');
  const result = await downloadRelease([], entry, entry.releases[0]!);
  expect(result.entries.map(e => e.info.version)).toEqual(['1.0.2']);
  expect(result.outcomes[0]!.outcome).toBe('added');
  expect([...files.keys()].filter(k => k.startsWith('cache:'))).toEqual([]);
});

it('refuses a download that does not match the catalog', async () => {
  const entry: CatalogApp = catalogOf(app('doom', [{ version: '1.0.2', sequence: '1000002' }])).apps[0]!;
  const file = entry.releases[0]!.files[0]!;
  served.set(file.url, 'doom 1.0.2 1000003');
  await expect(downloadRelease([], entry, entry.releases[0]!)).rejects.toEqual(new CatalogError('mismatch'));
  served.set(file.url, 'xxxx 1.0.2 1000002');
  await expect(downloadRelease([], entry, entry.releases[0]!)).rejects.toEqual(new CatalogError('mismatch'));
  served.delete(file.url);
  await expect(downloadRelease([], entry, entry.releases[0]!)).rejects.toEqual(new CatalogError('download'));
  expect([...files.keys()].filter(k => k.includes('library'))).toEqual([]);
});

describe('head units', () => {
  const X86 = 'qnx6.5-x86';
  const evoDoom = app('doom', [{ version: '1.0.2', sequence: '1000002' }]);
  const x86Doom = app('doom', [{ version: '0.1.0', sequence: '1000', content: `doom 0.1.0 1000 ${X86}` }]);
  const withUnits = (platforms: unknown) => parseCatalog({ schema: 1, generated: '2026-11-23T09:00:00Z',
    apps: [evoDoom], platforms }, Date.now());

  it('reads other head units\' applications from platforms, NBT Evo\'s from apps', () => {
    const catalog = withUnits({ [X86]: { apps: [x86Doom] } });
    expect(catalogApps(catalog).map(a => a.releases[0]!.version)).toEqual(['1.0.2']);
    expect(catalogApps(catalog, 'qnx6.5-armv7le')).toBe(catalog.apps);
    expect(catalogApps(catalog, X86).map(a => [a.releases[0]!.version, a.platform])).toEqual([['0.1.0', X86]]);
    expect(catalog.apps[0]!.platform).toBeUndefined();
    // A unit the catalog lists nothing for, and no catalog: nothing.
    expect(catalogApps(catalog, 'qnx8-aarch64le')).toEqual([]);
    expect(catalogApps(withUnits(undefined), X86)).toEqual([]);
    expect(catalogApps(undefined, X86)).toEqual([]);
  });

  it('leaves out a malformed unit, NBT Evo named there and a field that is no object', () => {
    for (const platforms of [[x86Doom], 'x', null]) expect(withUnits(platforms).platforms).toBeUndefined();
    const catalog = withUnits({ 'qnx6.5-armv7le': { apps: [x86Doom] }, 'QNX X86': { apps: [x86Doom] },
      'qnx7-x86': { apps: 'x' }, [X86]: { apps: [x86Doom, { id: 'bad' }] } });
    expect(Object.keys(catalog.platforms!)).toEqual([X86]);
    expect(catalogApps(catalog, X86).map(a => a.id)).toEqual(['doom']);
    expect(catalog.apps.map(a => a.releases[0]!.version)).toEqual(['1.0.2']);
  });

  it('offers and judges a car\'s updates from its own unit\'s list', () => {
    const catalog = withUnits({ [X86]: { apps: [x86Doom] } });
    const car = { id: 'doom', version: '0.0.9', sequence: '999', running: false };
    expect(onlineUpdate(catalog, car, false, undefined, X86)?.version).toBe('0.1.0');
    expect(onlineUpdate(catalog, car, false)?.version).toBe('1.0.2');
    expect(listsNewest(catalog, 'doom', Date.now(), X86)).toBe(true);
    expect(listsNewest(withUnits(undefined), 'doom', Date.now(), X86)).toBe(false);
  });

  it('downloads a unit\'s file only when the file is for that unit', async () => {
    const entry = catalogApps(withUnits({ [X86]: { apps: [x86Doom] } }), X86)[0]!;
    const file = entry.releases[0]!.files[0]!;
    served.set(file.url, `doom 0.1.0 1000 ${X86}`);
    const result = await downloadRelease([], entry, entry.releases[0]!);
    expect(result.entries.map(e => e.info.platform)).toEqual([X86]);
    // The same bytes listed under NBT Evo: refused.
    const evo = catalogOf({ ...x86Doom }).apps[0]!;
    await expect(downloadRelease([], evo, evo.releases[0]!)).rejects.toEqual(new CatalogError('mismatch'));
  });

  it('downloads NBT EVO\'s file for an EntryNav2 only when nbt-runner runs it', async () => {
    const ENTRYNAV2 = 'linux3.12-armv7hf';
    for (const [runner, refused] of [[' runner', false], ['', true]] as const) {
      const content = `doom 0.2.0 2000 qnx6.5-armv7le${runner}`;
      const entry = catalogApps(withUnits({ [ENTRYNAV2]: { apps: [app('doom', [{ version: '0.2.0', sequence: '2000', content }])] } }), ENTRYNAV2)[0]!;
      served.set(entry.releases[0]!.files[0]!.url, content);
      const result = downloadRelease([], entry, entry.releases[0]!);
      if (refused) await expect(result).rejects.toEqual(new CatalogError('mismatch'));
      else expect((await result).entries[0]!.info).toMatchObject({ platform: 'qnx6.5-armv7le', runner: true });
    }
  });
});

it('gives Downloads the icon of the release held, a patch having none of its own', () => {
  const icon = (n: string) => ({ uri: `https://nbtfoundry.github.io/icons/${n}.png`, sha256: n.repeat(64) });
  const release = (sequence: string, artwork?: ReturnType<typeof icon>) => ({ version: sequence, sequence, prerelease: false,
    compat: '', properties: [], text: [], notes: [], files: [], artwork });
  const app = (own: ReturnType<typeof icon>, ...releases: ReturnType<typeof release>[]) => ({ id: 'doom', name: 'Doom',
    summary: '', repo: 'r', license: 'l', category: 'games', artwork: own, releases }) as CatalogApp;
  const catalog = { generated: 0, fetchedAt: 0, apps: [app(icon('a'), release('2', icon('b')), release('1'))],
    platforms: { 'qnx6.5-x86': [app(icon('c'), release('2', icon('d')))] } };
  expect(catalogArtwork(catalog, 'doom', 'qnx6.5-armv7le', '2')).toEqual(icon('b'));
  expect(catalogArtwork(catalog, 'doom', 'qnx6.5-armv7le', '1')).toEqual(icon('a'));
  expect(catalogArtwork(catalog, 'doom', 'qnx6.5-x86', '2')).toEqual(icon('d'));
  // Not listed for that unit, or no catalog read yet.
  expect(catalogArtwork(catalog, 'doom', 'linux3.12-armv7hf', '9')).toEqual(icon('a'));
  expect(catalogArtwork(catalog, 'snake', 'qnx6.5-armv7le', '1')).toBeUndefined();
  expect(catalogArtwork(undefined, 'doom', 'qnx6.5-armv7le', '1')).toBeUndefined();
});
