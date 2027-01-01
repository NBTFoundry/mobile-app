// SPDX-License-Identifier: MPL-2.0
/** One list from the car, the downloads and the catalog: each application once, with its next step. */
import { appGroups, catalogOrder, searchApps } from '../src/store/appGroups';
import { appItem, appList, takesFiles, versionsOf } from '../src/store/appList';
import type { CarRecord } from '../src/store/cars';
import type { Catalog, CatalogApp } from '../src/store/catalog';
import type { LibraryEntry } from '../src/store/library';

jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));

/** `manager` left out: one that reads every format; `unread`: its version not read yet. */
const car = (apps: [string, string, string][] | undefined, manager?: [string, string] | null | 'unread'): CarRecord => ({
  id: '0123456789abcdef', name: 'My car', ssid: 's', passphrase: 'p', bssid: 'b', address: '1.1.1.1:80',
  keyAlias: 'car-0123456789abcdef', keyId: 'ab'.repeat(32), protection: 'tee',
  apps: apps?.map(([id, version, sequence]) => ({ id, version, sequence, running: false })),
  manager: manager === undefined ? { version: '0.21.0', sequence: '21000', formats: [3, 4], packages: [1, 2] }
    : manager === 'unread' ? undefined : manager && { version: manager[0], sequence: manager[1], formats: [3], packages: [1] },
});
const held = (app: string, version: string, sequence: string, permissions?: number, packageFormat?: number): LibraryEntry => ({
  sha256: `${app}${sequence}`.padEnd(64, '0'), fileName: `${app}.nbt`, size: 10, addedAt: 1,
  info: { app, version, sequence, compat: '', payloadSize: 0, payloadSha256: '', settings: [], permissions, packageFormat },
});
const online = (id: string, name: string, ...releases: [string, string, boolean?, string[]?, string?][]): CatalogApp => ({
  id, name, summary: `${name} summary`, repo: `NBTFoundry/nf-${id}`, license: 'MIT', category: 'games',
  releases: releases.map(([version, sequence, prerelease, uses, format]) => ({ version, sequence, prerelease: !!prerelease,
    compat: '', properties: [], text: [], notes: [], uses,
    files: format ? [{ name: 'f', url: 'u', size: 1, sha256: '', version, sequence, format }] : [] })),
});
const catalog = (...apps: CatalogApp[]): Catalog => ({ generated: 0, fetchedAt: 0, apps });

it('names the next step of an application on the car', () => {
  const doom = online('doom', 'Doom', ['1.0.24', '24']);
  const c = car([['doom', '1.0.23', '23']]);
  // Newer online only: get it first.
  expect(appItem('doom', c, [], catalog(doom), false)).toMatchObject({ name: 'Doom', onCar: true, step: 'get', target: '1.0.24' });
  // Downloaded: send it to the car.
  expect(appItem('doom', c, [held('doom', '1.0.24', '24')], catalog(doom), false)).toMatchObject({ step: 'update', target: '1.0.24' });
  // An older download does not hide the newer release.
  expect(appItem('doom', car([['doom', '1.0.22', '22']]), [held('doom', '1.0.23', '23')], catalog(doom), false))
    .toMatchObject({ step: 'get', target: '1.0.24' });
  // The car runs the newest: nothing to do, with or without a catalog.
  expect(appItem('doom', car([['doom', '1.0.24', '24']]), [held('doom', '1.0.24', '24')], catalog(doom), false))
    .toMatchObject({ step: 'none', target: undefined });
  expect(appItem('doom', c, [], undefined, false)).toMatchObject({ name: 'doom', step: 'none' });
});

it('offers the newest release the car\'s NBT Manager reads', () => {
  const doom = online('doom', 'Doom', ['1.0.23', '23', false, undefined, 'NBTMGR1'], ['1.0.24', '24', false, undefined, 'NBTMGR2']);
  const older = car([['doom', '1.0.22', '22']], ['0.19.0', '190']);
  expect(appItem('doom', older, [], catalog(doom), false)).toMatchObject({ step: 'get', target: '1.0.23' });
  const newer = { ...older, manager: { version: '0.20.0', sequence: '200', formats: [3, 4], packages: [1, 2] } };
  expect(appItem('doom', newer, [], catalog(doom), false)).toMatchObject({ step: 'get', target: '1.0.24' });
  // The stepping stone: a manager that reads NBTRLS3 only is offered the newest NBTRLS3 release.
  const manager = online('manager', 'NBT Manager', ['0.20.0', '200', false, undefined, 'NBTRLS3'],
    ['0.21.0', '210', false, undefined, 'NBTRLS4']);
  expect(appItem('manager', older, [], catalog(manager), false)).toMatchObject({ step: 'get', target: '0.20.0' });
  expect(appItem('manager', newer, [], catalog(manager), false)).toMatchObject({ step: 'get', target: '0.21.0' });
  // No car: the newest, waiting for one.
  expect(appItem('doom', undefined, [], catalog(doom), false)).toMatchObject({ step: 'none', wait: { reason: 'pair', version: '1.0.24' } });
});

it('downloads applications once a car is paired and its NBT Manager read', () => {
  const doom = online('doom', 'Doom', ['1.0.24', '24']);
  const manager = online('manager', 'NBT Manager', ['0.21.0', '21000']);
  // Still listed, greyed.
  const none = appList(undefined, [], catalog(doom, manager), false);
  expect(none.more.map(i => [i.id, i.step, i.wait?.reason])).toEqual([['doom', 'none', 'pair']]);
  // Paired, NBT Manager's version not read: read it first; NBT Manager's own update does not wait.
  const unread = car([['doom', '1.0.23', '23']], 'unread');
  expect(appItem('doom', unread, [], catalog(doom), false)).toMatchObject({ step: 'none', wait: { reason: 'read', version: '1.0.24' } });
  expect(appItem('manager', unread, [], catalog(manager), false)).toMatchObject({ step: 'get', wait: undefined });
  // A package already on this phone still goes to the car, which checks it reads it.
  expect(appItem('doom', unread, [held('doom', '1.0.24', '24')], catalog(doom), false)).toMatchObject({ step: 'update', wait: undefined });
  // An older manager (no version route) is known: it reads the first format.
  expect(appItem('doom', car([['doom', '1.0.23', '23']], null), [], catalog(doom), false)).toMatchObject({ step: 'get' });
});

it('shows a release the car cannot read yet, waiting for NBT Manager', () => {
  const diag = online('diag', 'Diagnostics', ['0.5.1', '5001', true, undefined, 'NBTMGR1'], ['0.6.0', '6000', true, undefined, 'NBTMGR2']);
  const old = car([['diag', '0.5.1', '5001']], ['0.19.2', '19002']);
  // The car runs the newest it reads: nothing to do, the newer one waits.
  const item = appItem('diag', old, [], catalog(diag), true);
  expect(item).toMatchObject({ step: 'none', wait: { reason: 'manager', version: '0.6.0', format: 'NBTMGR2' } });
  // It counts among the updates, so the greyed step shows.
  expect(appList(old, [], catalog(diag), true).updates.map(i => i.id)).toEqual(['diag']);
  // An older car is offered the newest it reads first.
  const older = car([['diag', '0.5.0', '5000']], ['0.19.2', '19002']);
  expect(appItem('diag', older, [], catalog(diag), true)).toMatchObject({ step: 'get', target: '0.5.1', wait: undefined });
  // A package downloaded before pairing that the car cannot read waits too, and does not hide the release it reads.
  const lib = [held('diag', '0.6.0', '6000', undefined, 2)];
  expect(appItem('diag', old, lib, catalog(diag), true)).toMatchObject({ step: 'none', wait: { reason: 'manager', version: '0.6.0' } });
  expect(appItem('diag', older, lib, catalog(diag), true)).toMatchObject({ step: 'get', target: '0.5.1' });
  expect(appItem('diag', old, lib, undefined, true)).toMatchObject({ step: 'none', wait: { reason: 'manager', version: '0.6.0' } });
  // An application with only releases the car cannot read shows among the rest, greyed.
  const only = online('gauges', 'Gauges', ['0.7.0', '7000', true, undefined, 'NBTMGR2']);
  expect(appList(old, [], catalog(only), true).more.map(i => [i.id, i.step, i.wait?.version])).toEqual([['gauges', 'none', '0.7.0']]);
  // A manager that reads it: nothing waits.
  const newer = { ...old, manager: { version: '0.20.1', sequence: '20001', formats: [3, 4], packages: [1, 2] } };
  expect(appItem('diag', newer, [], catalog(diag), true)).toMatchObject({ step: 'get', target: '0.6.0', wait: undefined });
  expect(appItem('diag', newer, lib, catalog(diag), true)).toMatchObject({ step: 'update', target: '0.6.0' });
  // Betas off: the beta does not wait either.
  expect(appItem('diag', old, [], catalog(diag), false).wait).toBeUndefined();
  // NBT Manager's own newer formats come through its stepping stone, never greyed.
  const manager = online('manager', 'NBT Manager', ['0.20.1', '20001', true, undefined, 'NBTRLS4']);
  expect(appItem('manager', old, [], catalog(manager), true).wait).toBeUndefined();
});

it('offers betas only when chosen', () => {
  const pcsx = online('pcsx', 'PCSX', ['0.1.1', '5'], ['0.2.0-beta', '6', true]);
  expect(appItem('pcsx', car([]), [], catalog(pcsx), false)).toMatchObject({ step: 'get', target: '0.1.1' });
  expect(appItem('pcsx', car([]), [], catalog(pcsx), true)).toMatchObject({ step: 'get', target: '0.2.0-beta' });
});

it('counts the applications left out for having only betas while betas are off', () => {
  const apps = catalog(online('doom', 'Doom', ['1.0.24', '24']), online('pcsx', 'PCSX', ['0.2.0', '6', true]),
    online('gauges', 'Gauges', ['0.6.2', '62', true]), online('fbneo', 'FBNeo', ['0.2.2', '22', true]));
  const off = appList(car([['gauges', '0.6.1', '61']]), [held('fbneo', '0.2.1', '21')], apps, false);
  // Gauges is on the car and FBNeo on the phone: only PCSX is out of sight.
  expect([off.more.map(i => i.id), off.betaOnly]).toEqual([['fbneo', 'doom'], 1]);
  const on = appList(car([['gauges', '0.6.1', '61']]), [held('fbneo', '0.2.1', '21')], apps, true);
  expect([on.more.map(i => i.id), on.betaOnly]).toEqual([['fbneo', 'doom', 'pcsx'], 0]);
});

it('installs what is downloaded and not on the car; without a car there is only the download', () => {
  const lib = [held('gauges', '0.2.0', '9')];
  expect(appItem('gauges', car([]), lib, undefined, false)).toMatchObject({ onCar: false, step: 'install', target: '0.2.0' });
  expect(appItem('gauges', undefined, lib, undefined, false)).toMatchObject({ onCar: false, step: 'none' });
  expect(appItem('gauges', undefined, [], catalog(online('gauges', 'Gauges', ['0.2.0', '9'])), false))
    .toMatchObject({ step: 'none', wait: { reason: 'pair' } });
});

it('treats NBT Manager as on the car, also on a car that does not say which it runs', () => {
  const manager = online('manager', 'NBT Manager', ['0.5.5', '55']);
  expect(appItem('manager', car([], ['0.5.4', '54']), [], catalog(manager), false)).toMatchObject({ onCar: true, step: 'get' });
  expect(appItem('manager', car([], ['0.5.4', '54']), [held('manager', '0.5.5', '55')], catalog(manager), false))
    .toMatchObject({ step: 'update', target: '0.5.5' });
  expect(appItem('manager', car([], ['0.5.5', '55']), [held('manager', '0.5.5', '55')], catalog(manager), false))
    .toMatchObject({ step: 'none' });
  expect(appItem('manager', car([], null), [held('manager', '0.5.5', '55')], catalog(manager), false))
    .toMatchObject({ onCar: true, installed: undefined, step: 'update' });
});

it('lists updates first, then the car’s applications, then the rest with downloads first', () => {
  const list = appList(car([['doom', '1.0.23', '23'], ['gauges', '0.2.0', '9'], ['test', 'v1', '1']], ['0.5.5', '55']),
    [held('doom', '1.0.24', '24'), held('fbneo', '0.1.1', '3')],
    catalog(online('manager', 'NBT Manager', ['0.5.5', '55']), online('doom', 'Doom', ['1.0.24', '24']),
      online('pcsx', 'PCSX', ['0.1.1', '5']), online('fbneo', 'FinalBurn Neo', ['0.1.1', '3']),
      online('snes9x', 'Snes9x', ['2.0-beta', '7', true])), false);
  expect(list.updates.map(i => i.id)).toEqual(['doom']);
  expect(list.onCar.map(i => i.id)).toEqual(['gauges', 'test']);
  // A beta alone is not offered; NBT Manager is up to date, so it stays on the Car tab.
  expect(list.more.map(i => [i.id, i.step])).toEqual([['fbneo', 'install'], ['pcsx', 'get']]);
});

it('shows an NBT Manager update with the updates, and nothing of the car before one is paired', () => {
  const apps = catalog(online('manager', 'NBT Manager', ['0.5.5', '55']), online('doom', 'Doom', ['1.0.24', '24']));
  expect(appList(car([], ['0.5.4', '54']), [], apps, false).updates.map(i => i.id)).toEqual(['manager']);
  const none = appList(undefined, [held('doom', '1.0.24', '24')], apps, false);
  expect([none.updates, none.onCar, none.more.map(i => [i.id, i.step])]).toEqual([[], [], [['doom', 'none']]]);
});

it('says whether the version on the car takes files, from what the phone knows of it', () => {
  const gauges = online('gauges', 'Gauges', ['0.3.0', '30', false, ['show', 'files']], ['0.2.0', '20', false, ['show']]);
  const on = (sequence: string) => car([['gauges', 'x', sequence]]);
  // The catalog's release of the version on the car.
  expect(takesFiles(appItem('gauges', on('20'), [], catalog(gauges), false), [])).toBe(false);
  expect(takesFiles(appItem('gauges', on('30'), [], catalog(gauges), false), [])).toBe(true);
  // A package on this phone says it too (bit 0x008: files).
  const lib = [held('gauges', '0.1.0', '10', 0x008)];
  expect(takesFiles(appItem('gauges', on('10'), lib, catalog(gauges), false), lib)).toBe(true);
  // An unknown version: the newest the phone knows; nothing known: undefined.
  expect(takesFiles(appItem('gauges', on('5'), [], catalog(gauges), false), [])).toBe(true);
  expect(takesFiles(appItem('gauges', on('5'), [], catalog(online('gauges', 'Gauges', ['0.3.0', '30'])), false), []))
    .toBeUndefined();
});

it('lists every version newest first: the catalog’s, the phone’s and the car’s', () => {
  const doom = online('doom', 'Doom', ['1.0.26-beta', '26', true], ['1.0.25', '25'], ['1.0.24', '24'], ['1.0.22-beta', '22', true]);
  const lib = [held('doom', '1.0.23', '23')];
  const item = appItem('doom', car([['doom', '1.0.22-beta', '22']]), lib, catalog(doom), false);
  const rows = (betas: boolean) => versionsOf(item, lib, betas).map(v => [v.version, !!v.release, !!v.held, v.installed]);
  // Without betas, the beta the car runs stays listed.
  expect(rows(false)).toEqual([['1.0.25', true, false, false], ['1.0.24', true, false, false],
    ['1.0.23', false, true, false], ['1.0.22-beta', true, false, true]]);
  expect(rows(true)[0]).toEqual(['1.0.26-beta', true, false, false]);
});

describe('categories', () => {
  const inCategory = (id: string, category: string): CatalogApp => ({ ...online(id, id, ['1.0.0', '1']), category });
  const tools = ['a', 'b', 'c', 'd'].map(id => inCategory(id, 'tool'));
  const emulators = ['e', 'f'].map(id => inCategory(id, 'emulator'));
  const c = car([]);

  it('folds a section by category, in the catalog\'s order, the unknown ones last', () => {
    const all = catalog(inCategory('x', 'screensaver'), ...emulators, ...tools, inCategory('g', 'game'));
    const more = appList(c, [held('local', '1', '1')], all, false).more;
    expect(appGroups(more, all).map(g => [g.category, g.items.map(i => i.id)])).toEqual([
      ['emulator', ['e', 'f']], ['tool', ['a', 'b', 'c', 'd']], ['game', ['g']], ['other', ['local', 'x']]]);
  });

  it('folds a short section and a single category too', () => {
    const all = catalog(...tools, ...emulators);
    const list = appList(car(tools.map(a => [a.id, '1.0.0', '1'])), [], all, false);
    expect(appGroups(list.more, all).map(g => [g.category, g.items.length])).toEqual([['emulator', 2]]);
    expect(appGroups(list.onCar, all).map(g => [g.category, g.items.length])).toEqual([['tool', 4]]);
    expect(appGroups([], all)).toEqual([]);
  });

  it('lists the catalog in its own order, what it does not list after', () => {
    const all = catalog(...tools, ...emulators);
    const list = appList(car([['f', '1.0.0', '1'], ['zz', '1', '1'], ['b', '1.0.0', '1']]), [held('local', '1', '1')], all, false);
    expect(catalogOrder([...list.onCar, ...list.more], all).map(i => i.id)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'zz', 'local']);
  });

  it('searches names, ids, summaries and category names, whatever the case and the accents', () => {
    const all = catalog({ ...inCategory('gauges', 'tool'), name: 'Gauges', summary: 'Boost and températures' },
      { ...inCategory('snes9x', 'emulator'), name: 'Snes9x', summary: 'Super Nintendo games' },
      { ...inCategory('game-gauge', 'game'), name: 'Racer', summary: 'A game with a gauge' });
    const items = appList(c, [held('local', '1', '1')], all, false).more;
    const names = (category: string) => ({ tool: 'Outils', game: 'Jeux', emulator: 'Émulateurs', other: 'Autres' })[category]!;
    const ids = (query: string) => searchApps(items, query, names).map(i => i.id);
    // A name that starts with it first, then the other matches.
    expect(ids('GAU')).toEqual(['gauges', 'game-gauge']);
    expect(ids('temperatures boost')).toEqual(['gauges']);
    expect(ids('emul')).toEqual(['snes9x']);
    expect(ids('autres')).toEqual(['local']);
    expect(ids('nintendo racer')).toEqual([]);
    expect(ids('  ')).toHaveLength(4);
  });
});

describe('the original NBT', () => {
  const X86 = 'qnx6.5-x86';
  const nbt = (apps: [string, string, string][]): CarRecord => ({ ...car(apps),
    manager: { version: '0.50.0', sequence: '50000', formats: [4], packages: [2], platform: X86 } });
  const forNbt = (entry: LibraryEntry): LibraryEntry => ({ ...entry, info: { ...entry.info, platform: X86 } });
  const evoDoom = online('doom', 'Doom', ['1.0.24', '24']);
  const evoManager = online('manager', 'NBT Manager', ['0.50.0', '50000'], ['0.51.0', '51000']);
  const nbtManager = { ...online('manager', 'NBT Manager', ['0.50.0', '50000'], ['0.50.1', '50001']), platform: X86 };
  const both: Catalog = { ...catalog(evoDoom, evoManager), platforms: { [X86]: [nbtManager] } };

  it('offers an original NBT only its own unit\'s applications and NBT Manager releases', () => {
    const list = appList(nbt([]), [], both, false);
    expect(list.more).toEqual([]);
    expect(list.updates.map(i => [i.id, i.step, i.target])).toEqual([['manager', 'get', '0.50.1']]);
    // A catalog that lists nothing for it: nothing to get, NBT Manager not even NBT Evo's.
    const evoOnly = appList(nbt([]), [], catalog(evoDoom, evoManager), false);
    expect([...evoOnly.updates, ...evoOnly.more]).toEqual([]);
    expect(evoOnly.betaOnly).toBe(0);
  });

  it('offers an NBT on the older stable NBT Manager the beta its unit needs, until one is stable', () => {
    const x86 = (...releases: [string, string, boolean?][]): Catalog => ({ ...catalog(online('manager', 'NBT Manager', ...releases)),
      platforms: { [X86]: [{ ...online('manager', 'NBT Manager', ...releases), platform: X86 }] } });
    const on = (version: string, sequence: string) => ({ ...nbt([]), manager: { ...nbt([]).manager!, version, sequence } });
    const now = x86(['0.59.1', '59001'], ['0.60.6', '60006', true], ['0.60.7', '60007', true]);
    expect(appItem('manager', on('0.59.1', '59001'), [], now, false)).toMatchObject({ step: 'get', target: '0.60.7' });
    expect(appItem('manager', on('0.60.6', '60006'), [], now, false)).toMatchObject({ step: 'get', target: '0.60.7' });
    expect(appItem('manager', on('0.60.7', '60007'), [], now, false)).toMatchObject({ step: 'none' });
    // A stable one with the fixes: later betas only for those who ask.
    const later = x86(['0.60.8', '60008'], ['0.61.0', '61000', true]);
    expect(appItem('manager', on('0.59.1', '59001'), [], later, false)).toMatchObject({ step: 'get', target: '0.60.8' });
    expect(appItem('manager', on('0.60.8', '60008'), [], later, false)).toMatchObject({ step: 'none' });
    // An NBT Evo: its stable one.
    expect(appItem('manager', car([], ['0.59.1', '59001']), [], now, false)).toMatchObject({ step: 'none' });
  });

  it('never sends NBT Evo\'s files to an original NBT, nor its own to an NBT Evo', () => {
    const library = [held('doom', '1.0.24', '24'), held('manager', '0.51.0', '51000'), forNbt(held('manager', '0.50.1', '50001'))];
    const onNbt = appList(nbt([['doom', '1.0.0', '1']]), library, undefined, false);
    expect(onNbt.updates.map(i => [i.id, i.step, i.held?.info.version])).toEqual([['manager', 'update', '0.50.1']]);
    expect(onNbt.onCar.map(i => [i.id, i.step, i.held])).toEqual([['doom', 'none', undefined]]);
    const onEvo = appList(car([], ['0.50.0', '50000']), library, undefined, false);
    expect(onEvo.updates.map(i => [i.id, i.step, i.held?.info.version])).toEqual([['manager', 'update', '0.51.0']]);
    expect(onEvo.more.map(i => [i.id, i.step])).toEqual([['doom', 'install']]);
    // No car: NBT Evo's.
    expect(appItem('manager', undefined, library, both, false).held?.info.version).toBe('0.51.0');
  });
});

describe('an EntryNav2', () => {
  const ENTRYNAV2 = 'linux3.12-armv7hf';
  const unit: CarRecord = { ...car([['doom', '1.0.0', '1']]),
    manager: { version: '0.54.0', sequence: '54000', formats: [4], packages: [1, 2], platform: ENTRYNAV2 } };
  const made = (entry: LibraryEntry, info: Partial<LibraryEntry['info']>): LibraryEntry => ({ ...entry, info: { ...entry.info, ...info } });

  it('is sent NBT EVO\'s packages that nbt-runner runs, and its own', () => {
    const library = [made(held('doom', '1.0.24', '24'), { runner: true }), held('compass', '1.0.0', '1'),
      made(held('manager', '0.54.1', '54001'), { platform: ENTRYNAV2 }), held('manager', '0.55.0', '55000')];
    const list = appList(unit, library, undefined, false);
    expect(list.updates.map(i => [i.id, i.step, i.target])).toEqual([['manager', 'update', '0.54.1'], ['doom', 'update', '1.0.24']]);
    expect(list.more).toEqual([]);
    expect(versionsOf(list.updates[0]!, library, false).map(v => v.version)).toEqual(['0.54.1', '0.54.0']);
  });
});
