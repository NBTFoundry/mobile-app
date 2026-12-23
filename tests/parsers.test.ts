// SPDX-License-Identifier: MPL-2.0
import { createHash } from 'node:crypto';
import { managerReading, managerReads, parseApps, parseAutostart, parseCrashes, parseManager, parsePair, parseSettings, parseStatus, parseTheme, parseWake, errorCode } from '../src/protocol/replies';
import { parseWifiCode } from '../src/protocol/wifiCode';
import { fileFormat, parsePackageHead } from '../src/protocol/packageHeader';

describe('reply parsers', () => {
  it('parses applications and keeps sequences as text', () => {
    expect(parseApps('APPS\t2\ntest\tv2\t18446744073709551615\t1\nclock\t1.0\t3\t0\n')).toEqual([
      { id: 'test', version: 'v2', sequence: '18446744073709551615', running: true },
      { id: 'clock', version: '1.0', sequence: '3', running: false },
    ]);
    expect(parseApps('APPS\t0\n')).toEqual([]);
    // As many as NBT Manager lists (16 up to 0.51).
    const many = Array.from({ length: 64 }, (_, i) => `app-${i}\t1.0\t1\t0\n`).join('');
    expect(parseApps(`APPS\t64\n${many}`)).toHaveLength(64);
    expect(() => parseApps(`APPS\t65\n${many}one-more\t1.0\t1\t0\n`)).toThrow();
  });
  it.each([
    'APPS\t1\n', 'APPS\t1\ntest\tv\t1\t2\n', 'APPS\t2\nt\tv\t1\t0\nt\tv\t1\t0\n', 'APPS\t17\n',
    'APPS\t1\ntest\tv\t1\t0', 'APPS\t01\nt\tv\t1\t0\n', 'APPS\t1\nT\tv\t1\t0\n', 'APPS\t1\nt\tv\t1.5\t0\n',
  ])('rejects malformed apps %#', text => expect(() => parseApps(text)).toThrow());

  it('parses settings', () => {
    expect(parseSettings('SETTINGS\t1\nbackground|Background|red|red,blue\n')).toEqual([
      { key: 'background', label: 'Background', value: 'red', choices: ['red', 'blue'] }]);
  });
  it.each([
    'SETTINGS\t1\nbg|Bg|green|red,blue\n', 'SETTINGS\t1\nbg|Bg|red|red,red\n',
    'SETTINGS\t1\nBg|Bg|red|red\n', 'SETTINGS\t1\nbg| Bg|red|red\n',
    'SETTINGS\t1\nbg|Bg|a|a,b,c,d,e,f,g\n', 'SETTINGS\t2\nbg|Bg|a|a\nbg|Bg|a|a\n',
  ])('rejects malformed settings %#', text => expect(() => parseSettings(text)).toThrow());

  it('parses status, including the paired car identity', () => {
    expect(parseStatus('STATUS\tverified\tReview and confirm on the car\n'))
      .toEqual({ state: 'verified', message: 'Review and confirm on the car' });
    expect(parseStatus('STATUS\tpaired\tPhone paired\nCAR\t02:11:22:33:44:55\t172.16.222.1:8080\n'))
      .toEqual({ state: 'paired', message: 'Phone paired', car: { bssid: '02:11:22:33:44:55', address: '172.16.222.1:8080' } });
  });
  it.each([
    'STATUS\tdone\tx\n', 'STATUS\twaiting\n', 'STATUS\twaiting\tx\nCAR\t02:11:22:33:44:55\t1.2.3.4:5\n',
    'STATUS\tpaired\tx\nCAR\t02:11:22:33:44\t1.2.3.4:5\n', 'STATUS\tfailed\tbad\x01\n',
  ])('rejects malformed status %#', text => expect(() => parseStatus(text)).toThrow());

  it('parses pair, wake and errors', () => {
    expect(parsePair('PAIR\tpending\t012345\n')).toBe('012345');
    expect(() => parsePair('PAIR\tpending\t12345\n')).toThrow();
    expect(parseWake('WAKE\tmoving\n')).toBe('moving');
    expect(() => parseWake('WAKE\tsoon\n')).toThrow();
    expect(errorCode('ERR busy\n')).toBe('busy');
    expect(errorCode('<html>')).toBe('unknown');
  });
});

describe('Wi-Fi code', () => {
  it('parses the car format with escapes', () => {
    expect(parseWifiCode('WIFI:T:WPA;S:DIRECT-ab\\;c;P:pass\\:word\\\\x;;'))
      .toEqual({ ssid: 'DIRECT-ab;c', passphrase: 'pass:word\\x' });
  });
  it.each([
    'WIFI:T:WPA;S:x;P:short;;', 'WIFI:T:WEP;S:x;P:longenough;;', 'WIFI:T:WPA;S:;P:longenough;;',
    'http://example.com', 'WIFI:T:WPA;S:x;P:longenough;', 'WIFI:T:WPA;S:x;S:y;P:longenough;;',
    'WIFI:T:WPA;S:x;P:longenough;H:true;;',
  ])('rejects %s', text => expect(() => parseWifiCode(text)).toThrow());
});

function makePackage(manifest: string, payload = 64, signature = 384, magic = 'NBTMGR1\n'): Uint8Array {
  const m = Buffer.from(manifest, 'ascii');
  const header = Buffer.alloc(24);
  header.write(magic, 0, 'ascii');
  header.writeUInt32BE(m.length, 8);
  header.writeUInt32BE(signature, 12);
  header.writeUInt32BE(0, 16);
  header.writeUInt32BE(payload, 20);
  return new Uint8Array(Buffer.concat([header, m, Buffer.alloc(signature), Buffer.alloc(payload)]));
}

describe('package header', () => {
  const sha = createHash('sha256').update('x').digest('hex');
  const manifest = (extra = '', app = 'test', size = 64, platform = 'qnx6.5-armv7le') => `app=${app}\npackage=${'ab'.repeat(16)}\nversion=v2\n`
    + `sequence=2\nplatform=${platform}\ncompat=demo-1\nsize=${size}\nsha256=${sha}\n${extra}`;
  it('reads the manifest', () => {
    const file = makePackage(manifest('bridge=1.0\nbridge-uses=\nbridge-optional=show\nsetting=bg|Background|red|red,blue\n'));
    const info = parsePackageHead(file.subarray(0, 2072), file.length);
    expect(info).toMatchObject({ app: 'test', version: 'v2', sequence: '2', compat: 'demo-1', payloadSize: 64,
      platform: 'qnx6.5-armv7le' });
    expect(info.settings).toHaveLength(1);
    expect(info.properties).toEqual([]);
    expect(info.text).toEqual([]);
  });
  it('reads whether nbt-runner runs it', () => {
    const bridge = (uses: string, optional = '') => `bridge=1.7\nbridge-uses=${uses}\nbridge-optional=${optional}\n`;
    const runner = (extra: string) => {
      const file = makePackage(manifest(extra));
      return parsePackageHead(file, file.length).runner;
    };
    expect([runner(bridge('show,runner')), runner(bridge('show', 'runner')), runner(bridge('show')), runner('')])
      .toEqual([true, undefined, undefined, undefined]);
  });
  it('reads the head unit it runs on: NBT EVO, the NBT or the EntryNav2, no other', () => {
    const linux = makePackage(manifest('', 'test', 64, 'linux3.12-armv7hf'));
    expect(parsePackageHead(linux, linux.length).platform).toBe('linux3.12-armv7hf');
    const x86 = makePackage(manifest('', 'test', 64, 'qnx6.5-x86'));
    expect(parsePackageHead(x86, x86.length).platform).toBe('qnx6.5-x86');
    for (const platform of ['qnx6.6-armv7le', 'qnx6.5-X86', '']) {
      const other = makePackage(manifest('', 'test', 64, platform));
      expect(() => parsePackageHead(other, other.length)).toThrow();
    }
  });
  it('reads the information for people, leaving malformed lines out', () => {
    const file = makePackage(manifest('setting=bg|Background|red|red,blue\nproperty=Upstream|1.9.117 (+2)\n'
      + 'property=Bad\nproperty= A|1\nproperty=Licence|PolyForm NC 1.0.0\ntext=First | line.\ntext=\n'
      + `text=${'x'.repeat(121)}\ntext=Last.\n`));
    const info = parsePackageHead(file.subarray(0, 2072), file.length);
    expect(info.properties).toEqual([{ label: 'Upstream', value: '1.9.117 (+2)' },
      { label: 'Licence', value: 'PolyForm NC 1.0.0' }]);
    expect(info.text).toEqual(['First | line.', '', 'Last.']);
  });
  it('rejects wrong lengths, magic, manager and size mismatches', () => {
    const good = makePackage(manifest());
    expect(() => parsePackageHead(good, good.length + 1)).toThrow();
    expect(() => parsePackageHead(makePackage(manifest(), 64, 256), good.length - 128)).toThrow();
    const wrongMagic = good.slice();
    wrongMagic[0] = 0x58;
    expect(() => parsePackageHead(wrongMagic, good.length)).toThrow();
    const manager = makePackage(manifest('', 'manager'));
    expect(() => parsePackageHead(manager, manager.length)).toThrow();
    const sized = makePackage(manifest('', 'test', 65));
    expect(() => parsePackageHead(sized, sized.length)).toThrow();
  });
  it('reads a compressed package (NBTMGR2): the executable\'s size, then the stored bytes\'', () => {
    const stored = (size: number, extra = '') => manifest(`stored_size=${size}\nstored_sha256=${sha}\n${extra}`, 'test', 200);
    const file = makePackage(stored(40, 'property=A|1\n'), 40, 384, 'NBTMGR2\n');
    const info = parsePackageHead(file.subarray(0, 2072), file.length);
    expect(info).toMatchObject({ app: 'test', payloadSize: 200, packageFormat: 2,
      properties: [{ label: 'A', value: '1' }] });
    expect(fileFormat(info)).toBe('NBTMGR2');
    expect(fileFormat(parsePackageHead(makePackage(manifest()), 24 + manifest().length + 384 + 64))).toBe('NBTMGR1');
    for (const bad of [
      makePackage(stored(41), 40, 384, 'NBTMGR2\n'),           // stored size differs from the file's
      makePackage(manifest('', 'test', 200), 40, 384, 'NBTMGR2\n'), // no stored lines
      makePackage(stored(40), 40, 384, 'NBTMGR1\n'),           // NBTMGR1 with a different size
      makePackage(stored(40), 40, 384, 'NBTMGR3\n'),
    ]) expect(() => parsePackageHead(bad, bad.length)).toThrow();
  });
});

const COMPONENTS_V1 = ['launcher', 'gui', 'worker', 'plugin_lib', 'plugin_manifest', 'plugin_xml', 'plugin_text',
  'plugin_images'];
const COMPONENTS_V2 = [...COMPONENTS_V1, 'capture_lib'];

/** A manager release as tools/package_release.py writes it. */
function makeRelease(sizes: number[], extra = '', signature = 384, magic = 'NBTRLS1\n',
  named: string[] = [], stored?: number[], platform = 'qnx6.5-armv7le'): Uint8Array {
  const sha = createHash('sha256').update('y').digest('hex');
  const components = [...(magic === 'NBTRLS2\n' ? COMPONENTS_V2 : COMPONENTS_V1), ...named];
  let text = `version=dev47\nsequence=47\nplatform=${platform}\ncompat=nbt-evo-dev\n${extra}`;
  if (stored) text += `stored_sha256=${sha}\n`;
  components.forEach((name, i) => {
    text += `${name}_size=${sizes[i]}\n${name}_sha256=${sha}\n`;
    if (stored) text += `${name}_stored_size=${stored[i]}\n`;
  });
  const m = Buffer.from(text, 'ascii');
  const header = Buffer.alloc(16);
  header.write(magic, 0, 'ascii');
  header.writeUInt32BE(m.length, 8);
  header.writeUInt32BE(signature, 12);
  const payload = (stored ?? sizes).reduce((a, b) => a + b, 0);
  return new Uint8Array(Buffer.concat([header, m, Buffer.alloc(signature), Buffer.alloc(payload)]));
}

describe('manager release header', () => {
  const sizes = [100, 200, 300, 40, 5, 6, 7, 8];
  it('reads a manager release as the application "manager"', () => {
    const file = makeRelease(sizes, 'bridge=1.2|show,status\n');
    const info = parsePackageHead(file.subarray(0, 4096), file.length);
    expect(info).toMatchObject({ app: 'manager', version: 'dev47', sequence: '47', compat: 'nbt-evo-dev',
      payloadSize: 666, settings: [], platform: 'qnx6.5-armv7le' });
  });
  it('reads the original NBT\'s release and refuses another unit\'s', () => {
    const x86 = makeRelease(sizes, '', 384, 'NBTRLS4\n', [], [10, 20, 30, 4, 5, 6, 7, 8], 'qnx6.5-x86');
    expect(parsePackageHead(x86, x86.length)).toMatchObject({ app: 'manager', platform: 'qnx6.5-x86', format: 4 });
    const other = makeRelease(sizes, '', 384, 'NBTRLS1\n', [], undefined, 'qnx7-aarch64le');
    expect(() => parsePackageHead(other, other.length)).toThrow();
  });
  it('reads an NBTRLS2 manager release with capture_lib and rejects mismatches', () => {
    const file = makeRelease([...sizes, 64], 'bridge=1.3|show,status\n', 384, 'NBTRLS2\n');
    const info = parsePackageHead(file.subarray(0, 4096), file.length);
    expect(info).toMatchObject({ app: 'manager', version: 'dev47', sequence: '47', compat: 'nbt-evo-dev',
      payloadSize: 730, settings: [] });
    const badV2MagicWith8 = makeRelease(sizes, '', 384, 'NBTRLS2\n');
    expect(() => parsePackageHead(badV2MagicWith8, badV2MagicWith8.length)).toThrow();
  });
  it('reads an NBTRLS3 manager release with named components and rejects bad names', () => {
    const file = makeRelease([...sizes, 64, 9], 'bridge=1.7|show,runner\n', 384, 'NBTRLS3\n',
      ['runner', 'later_data']);
    expect(parsePackageHead(file.subarray(0, 4096), file.length)).toMatchObject({ app: 'manager',
      version: 'dev47', payloadSize: 739 });
    const plain = makeRelease(sizes, '', 384, 'NBTRLS3\n');
    expect(parsePackageHead(plain, plain.length)).toMatchObject({ payloadSize: 666 });
    for (const named of [['gui'], ['runner', 'runner'], ['Runner'], ['a'.repeat(25)]]) {
      const bad = makeRelease([...sizes, ...named.map(() => 1)], '', 384, 'NBTRLS3\n', named);
      expect(() => parsePackageHead(bad, bad.length)).toThrow();
    }
    const tooMany = Array.from({ length: 9 }, (_, i) => `part${i}`);
    const crowded = makeRelease([...sizes, ...tooMany.map(() => 1)], '', 384, 'NBTRLS3\n', tooMany);
    expect(() => parsePackageHead(crowded, crowded.length)).toThrow();
    const v2WithNamed = makeRelease([...sizes, 64, 9], '', 384, 'NBTRLS2\n', ['runner']);
    expect(() => parsePackageHead(v2WithNamed, v2WithNamed.length)).toThrow();
  });
  it('reads an NBTRLS4 manager release by its stored sizes', () => {
    const stored = [10, 20, 30, 4, 5, 6, 7, 8, 9, 1];
    const file = makeRelease([...sizes, 64, 9], 'bridge=1.7|show\n', 384, 'NBTRLS4\n', ['runner', 'later_data'], stored);
    expect(parsePackageHead(file.subarray(0, 4096), file.length)).toMatchObject({ app: 'manager', format: 4,
      payloadSize: 739 });
    expect(() => parsePackageHead(file, file.length + 1)).toThrow();
    // Without the stored lines, or the stored digest: refused.
    const plain = makeRelease(sizes, '', 384, 'NBTRLS4\n');
    expect(() => parsePackageHead(plain, plain.length)).toThrow();
    const text = Buffer.from(file).toString('latin1').replace(/stored_sha256=[0-9a-f]+\n/, '');
    const undigested = new Uint8Array(Buffer.from(text, 'latin1'));
    expect(() => parsePackageHead(undigested, undigested.length)).toThrow();
    const newer = makeRelease(sizes, '', 384, 'NBTRLS5\n');
    expect(() => parsePackageHead(newer, newer.length)).toThrow();
  });
  it('rejects wrong lengths, a missing component and a bad signature size', () => {
    const good = makeRelease(sizes);
    expect(() => parsePackageHead(good, good.length + 1)).toThrow();
    expect(() => parsePackageHead(good.subarray(0, 100), good.length)).toThrow();
    const short = makeRelease(sizes, '', 256);
    expect(() => parsePackageHead(short, short.length)).toThrow();
    const text = Buffer.from(good).toString('latin1').replace('plugin_images_size=8\n', 'plugin_image_size=8\n');
    const renamed = new Uint8Array(Buffer.from(text, 'latin1'));
    expect(() => parsePackageHead(renamed, renamed.length)).toThrow();
  });
});

describe('parseManager', () => {
  it('reads the installed release and the formats an update can use', () => {
    expect(parseManager('MANAGER\tdev126\t126\tNBTRLS1,NBTRLS2,NBTRLS3\n'))
      .toEqual({ version: 'dev126', sequence: '126', formats: [1, 2, 3], packages: [1] });
    expect(parseManager('MANAGER\tv2\t2\tNBTRLS1\n')).toEqual({ version: 'v2', sequence: '2', formats: [1], packages: [1] });
    // The package formats it installs; one a later manager adds is left out.
    expect(parseManager('MANAGER\tv3\t3\tNBTRLS1,NBTRLS4,NBTMGR1,NBTMGR2,NBTXYZ1\n'))
      .toEqual({ version: 'v3', sequence: '3', formats: [1, 4], packages: [1, 2] });
  });
  it.each([
    '', 'MANAGER\tv2\t2\tNBTRLS1', 'MANAGER\tv2\t2\n', 'MANAGER\tv 2\t2\tNBTRLS1\n',
    'MANAGER\tv2\t-1\tNBTRLS1\n', 'MANAGER\tv2\t2\tNBTRLS1,NBTRLS1\n', 'MANAGER\tv2\t2\tNBTMGR1\n',
    'MANAGER\tv2\t2\t\n', 'MANAGER\tv2\t2\tNBTRLS1\tqnx6.5-x86\textra\n', 'MANAGER\tv2\t2\tNBTRLS1,nbtmgr2\n',
    'MANAGER\tv2\t2\tNBTRLS1\tQNX x86\n', 'MANAGER\tv2\t2\tNBTRLS1\t\n', 'MANAGER\tv2\t2\tNBTRLS1\nPLATFORM\tqnx6.5-x86\n',
    'MANAGER\tv2\t2\tNBTRLS1,NBTMGR0\n',
  ])('rejects malformed replies %#', text => expect(() => parseManager(text)).toThrow());
  it('reads the head unit an original NBT\'s manager names in a fifth field', () => {
    expect(parseManager('MANAGER\tv1\t1\tNBTRLS4,NBTMGR2\tqnx6.5-x86\n'))
      .toEqual({ version: 'v1', sequence: '1', formats: [4], packages: [2], platform: 'qnx6.5-x86' });
    // NBT Evo is the unit a manager that names none runs on: named, it is left out the same.
    expect(parseManager('MANAGER\tv1\t1\tNBTRLS4\tqnx6.5-armv7le\n')).not.toHaveProperty('platform');
    // A unit this phone does not know yet stays named: nothing it holds is for it.
    expect(parseManager('MANAGER\tv1\t1\tNBTRLS4\tqnx8-aarch64le\n').platform).toBe('qnx8-aarch64le');
  });
  it('says which files the car reads', () => {
    const v3 = parseManager('MANAGER\tv3\t3\tNBTRLS1,NBTRLS2,NBTRLS3,NBTMGR1\n');
    const v4 = parseManager('MANAGER\tv4\t4\tNBTRLS3,NBTRLS4,NBTMGR1,NBTMGR2\n');
    expect(['NBTRLS3', 'NBTRLS4', 'NBTMGR1', 'NBTMGR2'].map(f => managerReads(v3, f))).toEqual([true, false, true, false]);
    expect(['NBTRLS3', 'NBTRLS4', 'NBTMGR1', 'NBTMGR2', 'NBTXYZ1'].map(f => managerReads(v4, f)))
      .toEqual([true, true, true, true, false]);
    // Before GET /v1/manager: up to NBTRLS2 and NBTMGR1. Not read yet, or no format named: the car says.
    expect(['NBTRLS2', 'NBTRLS3', 'NBTMGR1', 'NBTMGR2'].map(f => managerReads(null, f))).toEqual([true, false, true, false]);
    expect(managerReads(undefined, 'NBTMGR2')).toBe(true);
    expect(managerReads(v3, undefined)).toBe(true);
    // The NBT Manager a newer format needs; unknown names (from the catalog) give nothing.
    expect(['NBTMGR2', 'NBTRLS4', 'NBTMGR9', 'constructor', undefined].map(managerReading))
      .toEqual(['0.20.1', '0.20.1', undefined, undefined, undefined]);
  });
});

describe('parseTheme', () => {
  it('reads the theme the car shows', () => {
    expect(parseTheme('THEME\tbmw\n')).toBe('bmw');
    expect(parseTheme('THEME\tmini\n')).toBe('mini');
    expect(parseTheme('THEME\tsupra\n')).toBe('supra');
  });
  it.each(['', 'THEME\tbmw', 'THEME\tauto\n', 'THEME\tBMW\n', 'THEME\tbmw\tmini\n', 'THEME\t\n', 'THEME\trolls\n',
    'THEME\tbmw\n\n'])('rejects malformed replies %#', text => expect(() => parseTheme(text)).toThrow());
});

describe('parseAutostart', () => {
  it('reads the preference and the pause', () => {
    expect(parseAutostart('AUTOSTART\toff\tready\n')).toEqual({ on: false, paused: false });
    expect(parseAutostart('AUTOSTART\ton\tready\n')).toEqual({ on: true, paused: false });
    expect(parseAutostart('AUTOSTART\ton\tblocked\n')).toEqual({ on: true, paused: true });
    // Paused only matters while it is on.
    expect(parseAutostart('AUTOSTART\toff\tblocked\n')).toEqual({ on: false, paused: false });
  });
  it.each([
    '', 'AUTOSTART\ton\tready', 'AUTOSTART\tyes\tready\n', 'AUTOSTART\ton\n',
    'AUTOSTART\ton\tready\textra\n', 'OK\n',
  ])('rejects malformed replies %#', text => expect(() => parseAutostart(text)).toThrow());
});

describe('parseCrashes', () => {
  it('reads the crash reports, newest first as the car sent them', () => {
    expect(parseCrashes('CRASHES\t0\n')).toEqual([]);
    expect(parseCrashes('CRASHES\t2\ndoom\t1\t7\t2026-11-22 14:03:11\t1.0.23\tended by signal 11 (SIGSEGV, invalid memory access)\n'
      + 'manager\t0\t2\t2026-11-21 09:00:00\t0.3.1\tmanager GUI terminated by signal 11\n')).toEqual([
      { app: 'doom', slot: 1, report: '7', time: '2026-11-22 14:03:11', version: '1.0.23',
        ended: 'ended by signal 11 (SIGSEGV, invalid memory access)' },
      { app: 'manager', slot: 0, report: '2', time: '2026-11-21 09:00:00', version: '0.3.1',
        ended: 'manager GUI terminated by signal 11' },
    ]);
    // Fields a report lacked are empty.
    expect(parseCrashes('CRASHES\t1\ntest\t4\t1\t\t\t\n')[0]).toEqual(
      { app: 'test', slot: 4, report: '1', time: '', version: '', ended: '' });
  });
  it.each([
    '', 'CRASHES\t1\n', 'CRASHES\t0', 'CRASH\t0\n', 'CRASHES\t17\n',
    'CRASHES\t1\ntest\t5\t1\tt\tv\te\n', 'CRASHES\t1\ntest\t0\t0\tt\tv\te\n',
    'CRASHES\t1\nTest\t0\t1\tt\tv\te\n', 'CRASHES\t1\ntest\t0\t1\tt\tv\n',
    'CRASHES\t1\ntest\t0\t1\tt\tv\te\textra\n', 'CRASHES\t1\ntest\t0\t1\t\u00e9\tv\te\n',
    `CRASHES\t1\ntest\t0\t1\tt\tv\t${'x'.repeat(81)}\n`,
    'CRASHES\t2\ntest\t0\t1\tt\tv\te\ntest\t0\t2\tt\tv\te\n',
  ])('rejects malformed replies %#', text => expect(() => parseCrashes(text)).toThrow());
});
