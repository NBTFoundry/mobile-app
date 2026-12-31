// SPDX-License-Identifier: MPL-2.0
/** The installer sends the newest NBT Manager release the phone holds, and names a newer one online. */
import { installRelease, newerOnline, type BuiltIn } from '../src/installer/release';
import type { Catalog } from '../src/store/catalog';
import type { LibraryEntry } from '../src/store/library';

jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));

/** A kit build: a release built in. The store app: the key only. */
const built: BuiltIn = { available: true, version: '0.5.5', sequence: 5005, files: true };
const store: BuiltIn = { available: false, version: '', sequence: 0, files: true };
const held = (app: string, version: string, sequence: string): LibraryEntry => ({
  sha256: `${app}${sequence}`.padEnd(64, '0'), fileName: `${app}.nbt`, size: 10, addedAt: 1,
  info: { app, version, sequence, compat: '', payloadSize: 0, payloadSha256: '', settings: [] },
});
const fileOf = (entry: LibraryEntry) => `file:///library/${entry.sha256}.nbt`;
const accepts = (version: string, sequence: number) => () => ({ available: true, version, sequence });
const refuses = () => ({ available: false, version: '', sequence: 0 });
const catalog = (...releases: [string, string, boolean?, string?][]): Catalog => ({ generated: 0, fetchedAt: 0, apps: [{
  id: 'manager', name: 'NBT Manager', summary: '', repo: 'NBTFoundry/manager', license: 'MPL-2.0', category: 'system',
  releases: releases.map(([version, sequence, prerelease, format]) => ({ version, sequence, prerelease: !!prerelease,
    compat: '', properties: [], text: [], notes: [],
    files: format ? [{ name: 'f.nbtr', url: 'u', size: 1, sha256: '', version, sequence, format }] : [] })),
}] });

const sent = (b: BuiltIn) => ({ available: b.available, version: b.version, sequence: b.sequence, file: null });

describe('the release the store app sends', () => {
  it('is the library\'s, once the core accepts it', () => {
    expect(installRelease(store, [], refuses, fileOf)).toEqual(sent(store));
    const release = held('manager', '0.8.0', '8000');
    expect(installRelease(store, [release], accepts('0.8.0', 8000), fileOf))
      .toEqual({ available: true, version: '0.8.0', sequence: 8000, file: fileOf(release) });
    // A file the key does not verify, or another application's package: nothing to send.
    expect(installRelease(store, [release], refuses, fileOf)).toEqual(sent(store));
    expect(installRelease(store, [held('doom', '1.0.24', '9000')], accepts('1.0.24', 9000), fileOf)).toEqual(sent(store));
  });

  it('never sends a patch: a whole release only', () => {
    const patched = { ...held('manager', '0.8.0', '8000'), patch: { sha256: 'a', size: 1 } } as unknown as LibraryEntry;
    expect(installRelease(store, [patched], accepts('0.8.0', 8000), fileOf)).toEqual(sent(store));
  });

  it('is none in a build without the key', () => {
    const none: BuiltIn = { ...store, files: false };
    let asked = 0;
    const count = () => { asked += 1; return { available: true, version: '0.8.0', sequence: 8000 }; };
    expect(installRelease(none, [held('manager', '0.8.0', '8000')], count, fileOf)).toEqual(sent(none));
    expect(asked).toBe(0);
  });
});

describe('the release a kit build sends', () => {
  it('is the built-in one until the library holds a newer one the core accepts', () => {
    expect(installRelease(built, [], refuses, fileOf)).toEqual(sent(built));
    const newer = held('manager', '0.8.0', '8000');
    expect(installRelease(built, [newer], accepts('0.8.0', 8000), fileOf))
      .toEqual({ available: true, version: '0.8.0', sequence: 8000, file: fileOf(newer) });
  });

  it('never goes back, and never takes a file the core refuses', () => {
    let asked = 0;
    const count = () => { asked += 1; return { available: true, version: '0.5.0', sequence: 5000 }; };
    // Older or the same in the library: the core is not even asked.
    expect(installRelease(built, [held('manager', '0.5.0', '5000')], count, fileOf).file).toBeNull();
    expect(installRelease(built, [held('manager', '0.5.5', '5005')], count, fileOf).file).toBeNull();
    expect(asked).toBe(0);
    // The manifest says newer, the signed release does not, or the signature fails.
    expect(installRelease(built, [held('manager', '0.8.0', '8000')], count, fileOf)).toEqual(sent(built));
    expect(installRelease(built, [held('manager', '0.8.0', '8000')], refuses, fileOf)).toEqual(sent(built));
    expect(asked).toBe(1);
  });
});

describe('the release to download', () => {
  it('is the catalog\'s when the phone holds none or an older one', () => {
    const one = catalog(['0.8.0', '8000']);
    expect(newerOnline(one, false, store, sent(store))?.release.version).toBe('0.8.0');
    expect(newerOnline(one, false, built, sent(built))?.release.version).toBe('0.8.0');
    expect(newerOnline(catalog(['0.5.5', '5005']), false, built, sent(built))).toBeUndefined();
    expect(newerOnline(undefined, false, store, sent(store))).toBeUndefined();
    // Downloaded: nothing more to get.
    expect(newerOnline(one, false, store, { available: true, version: '0.8.0', sequence: 8000, file: 'f' })).toBeUndefined();
  });

  it('follows the betas choice and stays quiet in a build without the key', () => {
    const both = catalog(['0.8.0', '8000'], ['0.9.0', '9000', true]);
    expect(newerOnline(both, false, store, sent(store))?.release.version).toBe('0.8.0');
    expect(newerOnline(both, true, store, sent(store))?.release.version).toBe('0.9.0');
    const none: BuiltIn = { ...store, files: false };
    expect(newerOnline(both, true, none, sent(none))).toBeUndefined();
  });

  it('is one the phone\'s installer core reads', () => {
    const both = catalog(['0.20.0', '200', false, 'NBTRLS3'], ['0.21.0', '210', false, 'NBTRLS4']);
    // A build from before NBTRLS4 does not say: up to NBTRLS3.
    expect(newerOnline(both, false, store, sent(store))?.release.version).toBe('0.20.0');
    const current: BuiltIn = { ...store, formats: ['NBTRLS1', 'NBTRLS2', 'NBTRLS3', 'NBTRLS4'] };
    expect(newerOnline(both, false, current, sent(current))?.release.version).toBe('0.21.0');
  });
});

describe('an original NBT, once the core has read the head unit', () => {
  const X86 = 'qnx6.5-x86';
  const evo = held('manager', '0.50.0', '50000');
  const nbt: LibraryEntry = { ...held('manager', '0.50.0', '50000'), sha256: 'b'.repeat(64), info: { ...evo.info, platform: X86 } };

  it('is sent its own unit\'s release, never NBT Evo\'s or a kit\'s built-in one', () => {
    expect(installRelease(store, [evo, nbt], accepts('0.50.0', 50000), fileOf, X86)).toMatchObject({ file: fileOf(nbt) });
    expect(installRelease(store, [evo, nbt], accepts('0.50.0', 50000), fileOf)).toMatchObject({ file: fileOf(evo) });
    expect(installRelease(store, [evo], accepts('0.50.0', 50000), fileOf, X86)).toEqual(sent(store));
    expect(installRelease(built, [evo], accepts('0.50.0', 50000), fileOf, X86)).toEqual(sent(store));
  });

  it('names its own unit\'s release online', () => {
    const units: Catalog = { ...catalog(['0.50.0', '50000']), platforms: { [X86]: [{ ...catalog(['0.50.1', '50001']).apps[0]!, platform: X86 }] } };
    const none = sent(store);
    expect(newerOnline(units, false, store, none, X86)?.release.version).toBe('0.50.1');
    expect(newerOnline(units, false, store, none)?.release.version).toBe('0.50.0');
    expect(newerOnline(catalog(['0.50.0', '50000']), false, store, none, X86)).toBeUndefined();
  });

  it('gets the beta with its fixes until a stable release has them', () => {
    const none = sent(store);
    const offered = (betas: boolean, platform: string, ...releases: [string, string, boolean?][]) =>
      newerOnline({ ...catalog(...releases), platforms: { [X86]: catalog(...releases).apps } }, betas, store, none, platform)?.release.version;
    const old: [string, string] = ['0.59.1', '59001'];
    expect(offered(false, X86, old, ['0.60.5', '60005', true])).toBe('0.59.1');
    expect(offered(false, X86, old, ['0.60.6', '60006', true])).toBe('0.60.6');
    expect(offered(false, X86, ['0.60.6', '60006', true])).toBe('0.60.6');
    expect(offered(false, X86, old, ['0.60.6', '60006'], ['0.61.0', '61000', true])).toBe('0.60.6');
    expect(offered(true, X86, old, ['0.60.6', '60006'], ['0.61.0', '61000', true])).toBe('0.61.0');
    // The other units: the stable one, however old.
    expect(offered(false, 'qnx6.5-armv7le', old, ['0.60.6', '60006', true])).toBe('0.59.1');
  });
});
