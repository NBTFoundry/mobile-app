// SPDX-License-Identifier: MPL-2.0
/** Patches: which one a car takes, checked and kept in the package's place, and the package when it does not do. */
import { createHash } from 'crypto';
import { appItem, versionsOf } from '../src/store/appList';
import type { CarRecord } from '../src/store/cars';
import { CatalogError, parseCatalog, type CatalogApp } from '../src/store/catalog';
import { bindLibrary, fetchFull, startDownload } from '../src/store/downloads';
import { addPackage, heldFile, loadLibrary, refusePatch, type LibraryEntry } from '../src/store/library';
import { downloadSize, patchFor, readyFor } from '../src/store/patches';

const files = new Map<string, Buffer>();
const downloads: string[] = [];
let served = new Map<string, Buffer>();
jest.mock('expo-file-system', () => {
  const join = (parent: { uri: string } | string, name: string) => `${typeof parent === 'string' ? parent : parent.uri}/${name}`;
  class Directory {
    uri: string;
    constructor(parent: { uri: string } | string, name: string) { this.uri = join(parent, name); }
    get exists() { return true; }
    create() {}
  }
  class File {
    uri: string;
    constructor(parent: { uri: string } | string, name?: string) { this.uri = name === undefined ? String(parent) : join(parent, name); }
    get exists() { return files.has(this.uri); }
    delete() { files.delete(this.uri); }
    async text() { return files.get(this.uri)!.toString(); }
    async write(text: string) { files.set(this.uri, Buffer.from(text)); }
    async move(target: File) { files.set(target.uri, files.get(this.uri)!); files.delete(this.uri); }
    static async downloadFileAsync(url: string, target: File, options: { onProgress?: (p: { bytesWritten: number }) => void }) {
      downloads.push(url.split('/').pop()!);
      const content = served.get(url);
      if (!content) throw new Error('404');
      options.onProgress?.({ bytesWritten: content.length });
      files.set(target.uri, content);
    }
  }
  return { Directory, File, Paths: { document: 'doc:', cache: 'cache:' } };
});
jest.mock('../src/car/nativeLink', () => ({ KeyError: class extends Error {} }));
jest.mock('../modules/car-link', () => ({
  CarLink: {
    inspect: async (uri: string, length: number) => {
      const content = files.get(uri)!;
      return { size: content.length, sha256: jest.requireActual('crypto').createHash('sha256').update(content).digest('hex'),
        head: content.subarray(0, length).toString('hex') };
    },
  },
}));

const EVO = 'qnx6.5-armv7le';
const X86 = 'qnx6.5-x86';
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const words = (...values: number[]) => { const b = Buffer.alloc(values.length * 4); values.forEach((v, i) => b.writeUInt32BE(v, i * 4)); return b; };
const signature = Buffer.alloc(384, 1);

function packageOf(app: string, version: string, sequence: number, platform = EVO) {
  const payload = Buffer.alloc(9000, sequence);
  const manifest = Buffer.from(`app=${app}\npackage=${'ab'.repeat(16)}\nversion=${version}\nsequence=${sequence}\nplatform=${platform}\n`
    + `compat=nbt_6.5_armv7\nsize=${payload.length}\nsha256=${sha(payload)}\nbridge=1.7\nbridge-uses=show\ntext=Hello\n`);
  const head = Buffer.concat([Buffer.from('NBTMGR1\n'), words(manifest.length, 384, 0, payload.length), manifest, signature]);
  return { head, payload, file: Buffer.concat([head, payload]) };
}
/** A patch: its lines as the manager's tools/patch_package.py writes them. `made`: what it gives. */
function patchOf(app: string, version: string, made: Buffer, head: Buffer, { base = 'old', assets = 'none', fill = 7 } = {}) {
  const stored = Buffer.concat([head, Buffer.alloc(100, fill)]);
  const manifest = Buffer.from(`app=${app}\nversion=${version}\nbase_size=${base.length}\nbase_sha256=${sha(Buffer.from(base))}\n`
    + `size=${made.length}\nsha256=${sha(made)}\nhead_size=${head.length}\nsegments_size=100\nassets=${assets}\n`
    + `${assets === 'kept' ? `assets_tree=${'2'.repeat(64)}\n` : ''}stored_size=${stored.length}\nstored_sha256=${sha(stored)}\n`);
  return Buffer.concat([Buffer.from('NBTDLT1\n'), words(manifest.length, 384), manifest, signature, stored]);
}

const none = Buffer.alloc(0);
const doom = packageOf('doom', '1.6.1', 161);
const release = Buffer.alloc(9000, 5);
const url = (app: string, name: string) => `https://github.com/NBTFoundry/${app}/releases/download/v1/${name}`;

/** An application with one release and its patches, all of them served. */
function listed(app: string, version: string, sequence: string, file: Buffer, patches: [string | undefined, Buffer][], platform = EVO): CatalogApp {
  const name = `${app}-${version}${app === 'manager' ? '.nbtr' : '.nbt'}`;
  served.set(url(app, name), file);
  for (const [from, data] of patches) served.set(url(app, `${app}-${version}${from ? `-from-${from}` : '-whole'}.nbtd`), data);
  const entry = { id: app, name: app, summary: 's', repo: `NBTFoundry/${app}`, license: 'MPL-2.0', category: 'game', releases: [{
    version, sequence, prerelease: false, compat: 'nbt', files: [{ name, url: url(app, name), size: file.length, sha256: sha(file),
      version, sequence, format: app === 'manager' ? 'NBTRLS3' : 'NBTMGR1' }],
    deltas: patches.map(([from, data]) => ({ from, size: data.length, sha256: sha(data) })) }] };
  const catalog = parseCatalog(JSON.parse(JSON.stringify({ schema: 1, generated: '2026-12-29T00:00:00Z',
    ...(platform === EVO ? { apps: [entry] } : { apps: [], platforms: { [platform]: { apps: [entry] } } }) })), 1);
  return platform === EVO ? catalog.apps[0]! : catalog.platforms![platform]![0]!;
}
const car = (apps: [string, string, string][], manager: [string, string] = ['0.59.0', '59000'], patches = true): CarRecord => ({
  id: '0123456789abcdef', name: 'My car', ssid: 's', passphrase: 'p', address: '1.1.1.1:80', keyAlias: 'car-0123456789abcdef',
  keyId: 'ab'.repeat(32), protection: 'tee', apps: apps.map(([id, version, sequence]) => ({ id, version, sequence, running: false })),
  manager: { version: manager[0], sequence: manager[1], formats: [3], packages: [1, 2], ...(patches ? { patches: true } : {}) },
});
let library: LibraryEntry[] = [];
const stored = () => [...files.keys()].filter(uri => /\.nbtd?$/.test(uri)).map(uri => uri.split('.').pop());

beforeEach(() => {
  files.clear();
  downloads.length = 0;
  served = new Map();
  library = [];
  bindLibrary(() => library, entries => { library = entries; });
});

describe('the patch for a car', () => {
  const small = patchOf('doom', '1.6.1', doom.payload, doom.head);
  const big = patchOf('doom', '1.6.1', doom.payload, doom.head, { base: 'older', assets: 'kept' });

  it('is the one made from the version it runs, when its NBT Manager takes patches', () => {
    const app = listed('doom', '1.6.1', '161', doom.file, [['1.6.0', small], ['1.5.0', big]]);
    const [r] = app.releases as [typeof app.releases[0]];
    expect(patchFor(r, 'doom', car([['doom', '1.6.0', '160']]), [])?.url).toBe(url('doom', 'doom-1.6.1-from-1.6.0.nbtd'));
    expect(patchFor(r, 'doom', car([['doom', '1.5.0', '150']]), [])?.from).toBe('1.5.0');
    expect(patchFor(r, 'doom', car([['doom', '1.4.0', '140']]), [])).toBeUndefined();
    expect(patchFor(r, 'doom', car([]), [])).toBeUndefined();
    expect(patchFor(r, 'doom', undefined, [])).toBeUndefined();
    expect(patchFor(r, 'doom', car([['doom', '1.6.0', '160']], undefined, false), [])).toBeUndefined();
    expect(downloadSize(r, 'doom', car([['doom', '1.6.0', '160']]), [])).toBe(small.length);
    expect(downloadSize(r, 'doom', car([]), [])).toBe(doom.file.length);
  });

  it('is NBT Manager\'s from its version, else the whole release compressed', () => {
    const app = listed('manager', '0.60.0', '60000', release, [
      [undefined, patchOf('manager', '0.60.0', release, none, { base: '', fill: 3 })], ['0.59.0', patchOf('manager', '0.60.0', release, none)]]);
    const r = app.releases[0]!;
    r.deltas![0]!.size += 500; // the whole release is the larger one
    expect(patchFor(r, 'manager', car([]), [])?.from).toBe('0.59.0');
    expect(patchFor(r, 'manager', car([], ['0.58.2', '58002']), [])).toMatchObject({ url: url('manager', 'manager-0.60.0-whole.nbtd') });
  });

  it('leaves out malformed ones, and a whole package of an application', () => {
    const app = listed('doom', '1.6.1', '161', doom.file, [['1.6.0', small]]);
    const entry = { id: 'doom', name: 'd', summary: 's', repo: 'NBTFoundry/doom', license: 'l', category: 'game', releases: [{
      ...app.releases[0]!, artwork: undefined, deltas: [{ from: '../x', size: 1, sha256: 'a'.repeat(64) }, { size: 1, sha256: 'a'.repeat(64) },
        { from: '1', size: 0, sha256: 'a'.repeat(64) }, { from: '1', size: 1, sha256: 'A' }, null] }] };
    const parsed = parseCatalog({ schema: 1, generated: '2026-12-29T00:00:00Z', apps: [entry] }, 1);
    expect(parsed.apps[0]!.releases[0]!.deltas).toBeUndefined();
  });
});

describe('a downloaded patch', () => {
  const patch = patchOf('doom', '1.6.1', doom.payload, doom.head);
  const from160 = car([['doom', '1.6.0', '160']]);

  it('stands for the package: only it is downloaded, kept over a restart and sent', async () => {
    const app = listed('doom', '1.6.1', '161', doom.file, [['1.6.0', patch]]);
    expect(await startDownload(app, app.releases[0]!, from160)).toBe(true);
    expect(downloads).toEqual(['doom-1.6.1-from-1.6.0.nbtd']);
    expect(library[0]).toMatchObject({ sha256: sha(doom.file), size: patch.length, fileName: 'doom-1.6.1.nbt',
      info: { app: 'doom', version: '1.6.1', sequence: '161', text: ['Hello'] }, patch: { from: '1.6.0' } });
    expect(heldFile(library[0]!)).toEqual({ uri: `doc:/library/${sha(patch)}.nbtd`, size: patch.length, sha256: sha(patch) });
    expect(await loadLibrary()).toEqual(library);
    const catalog = { generated: 0, fetchedAt: 0, apps: [app] };
    expect(appItem('doom', from160, library, catalog, false)).toMatchObject({ step: 'update', target: '1.6.1' });
    // A car with another version is offered the package, whose download then takes the patch's place.
    const other = car([['doom', '1.5.0', '150']]);
    expect(readyFor(library[0]!, other)).toBe(false);
    const item = appItem('doom', other, library, catalog, false);
    expect(item).toMatchObject({ step: 'get', target: '1.6.1' });
    expect(versionsOf(item, library, false, other)[0]!.held).toBeUndefined();
    expect(versionsOf(item, library, false, from160)[0]!.held).toBe(library[0]);
    expect(await startDownload(app, app.releases[0]!, other)).toBe(true);
    expect(library).toHaveLength(1);
    expect(library[0]!.patch).toBeUndefined();
    expect(stored()).toEqual(['nbt']);
    expect(appItem('doom', other, library, catalog, false).step).toBe('update');
  });

  it('of NBT Manager for another head unit names that unit', async () => {
    const app = listed('manager', '0.60.0', '60000', release, [['0.59.0', patchOf('manager', '0.60.0', release, none)]], X86);
    await startDownload(app, app.releases[0]!, car([]));
    expect(library[0]).toMatchObject({ info: { app: 'manager', version: '0.60.0', platform: X86, format: 3 }, patch: { unit: X86 } });
    expect(await loadLibrary()).toEqual(library);
  });

  it('that does not check, or is gone, leaves the package to be downloaded', async () => {
    const other = packageOf('doom', '1.6.1', 162);
    const wrong = [patchOf('doom', '1.6.2', doom.payload, doom.head), patchOf('snake', '1.6.1', doom.payload, doom.head),
      patchOf('doom', '1.6.1', doom.payload, other.head), patchOf('doom', '1.6.1', other.payload, doom.head),
      patch.subarray(0, 300), Buffer.concat([patch, Buffer.from('x')]), doom.file.subarray(0, 700),
      patchOf('doom', '1.6.1', doom.payload, packageOf('doom', '1.6.1', 161, X86).head), undefined];
    for (const data of wrong) {
      library = [];
      const app = listed('doom', '1.6.1', '161', doom.file, [['1.6.0', data ?? patch]]);
      if (!data) served.delete(url('doom', 'doom-1.6.1-from-1.6.0.nbtd'));
      expect(await startDownload(app, app.releases[0]!, from160)).toBe(true);
      expect(library.map(e => [e.info.version, e.patch])).toEqual([['1.6.1', undefined]]);
      expect([...files.keys()].filter(k => k.startsWith('cache:'))).toEqual([]);
      files.clear();
    }
  });

  it('a car refused is replaced by the package, at once or with the next download', async () => {
    const app = listed('doom', '1.6.1', '161', doom.file, [['1.6.0', patch]]);
    const name = url('doom', 'doom-1.6.1.nbt');
    await startDownload(app, app.releases[0]!, from160);
    served.delete(name);
    await expect(fetchFull(library[0]!, () => undefined)).rejects.toEqual(new CatalogError('download'));
    // Kept over a restart: the patch is not sent or downloaded again.
    library = await loadLibrary();
    expect(library[0]!.patch?.refused).toBe(true);
    expect(patchFor(app.releases[0]!, 'doom', from160, library)).toBeUndefined();
    expect(appItem('doom', from160, library, { generated: 0, fetchedAt: 0, apps: [app] }, false).step).toBe('get');
    served.set(name, doom.file);
    const seen: number[] = [];
    const full = await fetchFull(library[0]!, fraction => seen.push(fraction));
    expect(full).toMatchObject({ sha256: sha(doom.file), size: doom.file.length });
    expect(full.patch).toBeUndefined();
    expect(library).toEqual([full]);
    expect(seen).toEqual([1]);
    expect(stored()).toEqual(['nbt']);
  });

  it('gives way to the package picked by hand', async () => {
    const app = listed('doom', '1.6.1', '161', doom.file, [['1.6.0', patch]]);
    await startDownload(app, app.releases[0]!, from160);
    files.set('cache:/picked', doom.file);
    library = (await addPackage(library, 'cache:/picked', 'doom.nbt')).entries;
    expect(library.map(e => e.patch)).toEqual([undefined]);
    expect(stored()).toEqual(['nbt']);
    // Nothing to mark on a package.
    expect(await refusePatch(library, library[0]!.sha256)).toEqual(library);
  });
});
