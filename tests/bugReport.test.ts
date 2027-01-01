// SPDX-License-Identifier: MPL-2.0
/** Bug reports: masking, the report's text against the intake's rules, the queue and sending. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanContact, composeReport, type PhoneFacts, type ReportDetails } from '../src/bugreport/compose';
import { phoneLog } from '../src/bugreport/phoneLog';
import { noteFault } from '../src/store/faults';
import { endReport, loadQueue, markPartSent, queueReport, QUEUE_MAX, QUEUE_MAX_AGE_MS, type NewPart } from '../src/bugreport/queue';
import { BUG_RULES, checkReport, imageKind, maskDescription, maskLog, reportCode } from '../src/bugreport/rules';
import { sendQueued, sendReport } from '../src/bugreport/send';
import { startActivity, updateActivity } from '../src/store/activity';
import type { Catalog } from '../src/store/catalog';

const mockFiles = new Map<string, string | Uint8Array>();

jest.mock('expo-file-system', () => {
  const joinPath = (parent: { uri: string } | string, name: string) => `${typeof parent === 'string' ? parent : parent.uri}/${name}`;
  const size = (value: string | Uint8Array | undefined) => (typeof value === 'string' ? Buffer.byteLength(value) : value?.length ?? 0);
  class File {
    uri: string;
    name: string;
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = name === undefined ? String(parent) : joinPath(parent, name);
      this.name = this.uri.split('/').pop() ?? '';
    }
    get exists() { return mockFiles.has(this.uri); }
    get size() { return size(mockFiles.get(this.uri)); }
    async move(destination: File) { mockFiles.set(destination.uri, mockFiles.get(this.uri) ?? ''); mockFiles.delete(this.uri); }
    async copy(destination: File) {
      if (!mockFiles.has(this.uri)) throw new Error('missing');
      mockFiles.set(destination.uri, mockFiles.get(this.uri)!);
    }
    delete() { mockFiles.delete(this.uri); }
    async text() { return String(mockFiles.get(this.uri) ?? ''); }
    async bytes() { return mockFiles.get(this.uri) as Uint8Array; }
    async write(text: string) { mockFiles.set(this.uri, text); }
  }
  class Directory {
    uri: string;
    constructor(parent: { uri: string } | string, name: string) { this.uri = joinPath(parent, name); }
    get exists() { return true; }
    create() {}
    list() { return [...mockFiles.keys()].filter(uri => uri.startsWith(`${this.uri}/`)).map(uri => new File(uri)); }
  }
  return { Directory, File, Paths: { document: 'doc:', cache: 'cache:' } };
});
jest.mock('expo-updates', () => ({ isEnabled: true }));
jest.mock('react-native', () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) } }));
jest.mock('../modules/car-link', () => ({ CarLink: { appVersion: () => ({ name: '0.11.0', code: 11000 }), addListener: () => ({ remove: () => undefined }) } }));
jest.mock('../modules/device-key', () => ({ DeviceKey: {} }));

const VECTORS = join(__dirname, '../src/crash/vectors/bug');
const INTAKE = 'https://intake.example';
const catalog = { crashIntake: INTAKE } as Catalog;
const ID = '0123456789abcdef0123456789abcdef';
const PHONE: PhoneFacts = { appVersion: '0.11.0', platform: 'android', system: '14', device: 'Google Pixel 6 (oriole)', language: 'fr' };
const DETAILS: ReportDetails = {
  id: ID, about: { kind: 'app', app: 'doom' }, manager: '0.40.3', unit: 'qnx6.5-x86', link: 'wifi', contact: '  someone@example.org\n',
  files: ['manager.log', 'image-1.png'],
  description: 'Doom freezes when I plug the pad.\nThe car was at 10.0.0.7, VIN WBA3A5C51DF123456.\n',
};
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);

/** Reads a shared vector; `UPDATE_VECTORS=1 yarn test bugReport` writes what the phone makes. */
function vector(name: string, made: string): string {
  const path = join(VECTORS, name);
  if (process.env.UPDATE_VECTORS || !existsSync(path)) writeFileSync(path, made);
  return readFileSync(path, 'utf8');
}

const parts = (extra: NewPart[] = []): NewPart[] => [
  { path: 'log/manager', type: 'text/plain; charset=utf-8', text: 'a log\n' },
  ...extra,
  { path: 'report', type: 'text/plain; charset=utf-8', text: composeReport(DETAILS, PHONE)! },
];

type Call = { url: string; body: unknown };
function answer(status: (url: string) => number | Error): Call[] {
  const calls: Call[] = [];
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), body: init?.body });
    const result = status(String(url));
    if (result instanceof Error) throw result;
    return { status: result } as Response;
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => {
  mockFiles.clear();
  (globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
});

describe('masking', () => {
  it('masks a log as the shared vector says', () => {
    const made = maskLog(readFileSync(join(VECTORS, 'log.in.txt'), 'utf8'));
    expect(made).toBe(vector('log.out.txt', made));
    for (const secret of ['192.168', '00:11:22', 'WBA3A5C51DF123456', 'fe80', '2001:db8', 'My Home', 'secret123', 'Fabien',
      'someone@', 'abcdef\n', 'My Song', 'slot 1', '0123456789abcdef0123456789abcdef0123', '\r', '\x07', '\0']) {
      expect(made).not.toContain(secret);
    }
    expect(made).toContain('kept: frames=1234 state=ready version 0.40.3');
  });

  it('keeps the newest lines of a long log, under the intake limit', () => {
    const made = maskLog(Array.from({ length: 60_000 }, (_, n) => `line ${n} of the debug log`).join('\n'));
    expect(Buffer.byteLength(made)).toBeLessThanOrEqual(BUG_RULES.maxLogBytes);
    expect(made.startsWith('[... truncated ...]\n')).toBe(true);
    expect(made.endsWith('line 59999 of the debug log')).toBe(true);
  });

  it('masks only addresses and VINs in the description', () => {
    expect(maskDescription(' name: Fabien at 10.0.0.7, mail me@example.org \x07')).toBe('name: Fabien at <ip>, mail me@example.org');
    expect(maskDescription('x'.repeat(5000))).toHaveLength(4000);
  });
});

describe('the report', () => {
  it('is the shared vector the intake tests accept', () => {
    const made = composeReport(DETAILS, PHONE)!;
    expect(made).toBe(vector('report.txt', made));
    expect(checkReport(made, ID)).toBe('');
    expect(made).toContain('Contact: someone@example.org\n');
    expect(made).toContain('Device: Google Pixel 6 oriole\n');
    expect(made).toContain('NBT Manager: 0.40.3\nHead unit: qnx6.5-x86\n');
    expect(made).toContain('at <ip>, VIN <vin>.');
  });

  it('leaves out what the phone does not know and refuses what cannot fit', () => {
    const bare = composeReport({ id: ID, about: { kind: 'phone' }, description: 'It broke', files: [], link: 'none' },
      { appVersion: '0.11.0', platform: 'ios', language: 'pt-BR' })!;
    expect(bare).toBe(`NBT Manager bug report\nReport: ${ID}\nPhone app: 0.11.0 (ios)\nAbout: phone app\nLink: none\nMasked: 4\n\nIt broke\n`);
    expect(composeReport({ ...DETAILS, description: ' \n' }, PHONE)).toBeUndefined();
    expect(composeReport({ ...DETAILS, id: 'short' }, PHONE)).toBeUndefined();
    expect(composeReport({ ...DETAILS, about: { kind: 'app', app: 'Bad App' } }, PHONE)).toBeUndefined();
    expect(composeReport({ ...DETAILS, files: ['../x.log'] }, PHONE)).toBeUndefined();
    // A head unit the phone cannot name safely is left out.
    expect(composeReport({ ...DETAILS, unit: 'QNX x86\nContact: x' }, PHONE)).not.toContain('Head unit');
    expect(cleanContact(`a\nb${'c'.repeat(200)}`)).toHaveLength(120);
    expect(reportCode(ID)).toBe('BR-01234567');
  });

  it('checks as the intake does', () => {
    const good = composeReport(DETAILS, PHONE)!;
    expect(checkReport(good, 'f'.repeat(32))).toBe('bad-report-id');
    expect(checkReport(good.replace('Link: wifi', 'Wifi: home'), ID)).toBe('unknown-header');
    expect(checkReport(good.replace('Masked: 4\n', ''), ID)).toBe('missing-header');
    expect(checkReport(good.replace('Link: wifi', 'Link: wifi\nLink: usb'), ID)).toBe('bad-format');
    expect(checkReport(good.replace('bug report', 'crash report'), ID)).toBe('bad-format');
  });

  it('tells pictures by their first bytes', () => {
    const bytes = (text: string) => Uint8Array.from(Buffer.from(text.padEnd(16, '\0'), 'latin1'));
    expect(imageKind(PNG)?.ext).toBe('png');
    expect(imageKind(bytes('\xff\xd8\xff\xe0'))?.ext).toBe('jpg');
    expect(imageKind(bytes('RIFF\0\0\0\0WEBP'))?.ext).toBe('webp');
    expect(imageKind(bytes('\0\0\0\x18ftypheic'))?.ext).toBe('heic');
    expect(imageKind(bytes('\0\0\0\x18ftypisom'))).toBeUndefined();
    expect(imageKind(bytes('<svg onload=x>'))).toBeUndefined();
    expect(imageKind(PNG.subarray(0, 8))).toBeUndefined();
  });

  it('lists this session without the car name', () => {
    const id = startActivity('Fabien’s Supra', 'Install Doom', 'Connecting');
    updateActivity(id, { phase: 'failed', detail: 'No answer from 192.168.0.1' });
    const log = phoneLog()!;
    expect(log.name).toBe('phone');
    expect(log.text).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z failed Install Doom: No answer from <ip>\n$/);
  });

  it('says why iOS could not join the car, in its place among the actions', () => {
    const before = phoneLog()!.text;
    noteFault('join-failed: ios-hotspot-8');
    expect(phoneLog()!.text).toMatch(/Z join-failed: ios-hotspot-8\n$/);
    expect(phoneLog()!.text.startsWith(before)).toBe(true);
  });
});

describe('the queue', () => {
  it('keeps a report until its last part went, then its code', async () => {
    mockFiles.set('cache:/shot.png', PNG);
    expect(await queueReport(ID, parts([{ path: 'image/1', type: 'image/png', uri: 'cache:/shot.png' }]), false, 1000)).toBe(true);
    expect(await queueReport(ID, parts(), false, 1000)).toBe(false);
    expect((await loadQueue(1000)).reports[0]!.parts.map(part => part.path)).toEqual(['log/manager', 'image/1', 'report']);
    expect(mockFiles.get(`doc:/bug-reports/${ID}-image-1`)).toBe(PNG);

    await markPartSent(ID, 'log/manager', 1000);
    expect(mockFiles.has(`doc:/bug-reports/${ID}-log-manager`)).toBe(false);
    expect((await loadQueue(1000)).reports[0]!.parts[0]!.sent).toBe(true);

    await endReport(ID, true, 2000);
    const queue = await loadQueue(2000);
    expect(queue).toEqual({ reports: [], history: [{ id: ID, sentAt: 2000 }] });
    expect([...mockFiles.keys()].filter(uri => uri.startsWith('doc:'))).toEqual(['doc:/bug-reports/index.json']);
  });

  it('drops what is off: too many, too old, a missing file, a stray file, a bad index', async () => {
    const id = (n: number) => String(n).repeat(32);
    for (let n = 1; n <= QUEUE_MAX + 1; n++) {
      const report = composeReport({ ...DETAILS, id: id(n), files: [] }, PHONE)!;
      expect(await queueReport(id(n), [{ path: 'report', type: 'text/plain; charset=utf-8', text: report }], false, 1000 + n)).toBe(true);
    }
    expect((await loadQueue(2000)).reports.map(report => report.id)).toEqual([id(2), id(3), id(4)]);
    expect(mockFiles.has(`doc:/bug-reports/${id(1)}-report`)).toBe(false);

    mockFiles.delete(`doc:/bug-reports/${id(2)}-report`);
    mockFiles.set('doc:/bug-reports/stray.txt', 'x');
    expect((await loadQueue(2000)).reports.map(report => report.id)).toEqual([id(3), id(4)]);
    expect(mockFiles.has('doc:/bug-reports/stray.txt')).toBe(false);

    expect((await loadQueue(1004 + QUEUE_MAX_AGE_MS)).reports.map(report => report.id)).toEqual([id(4)]);
    mockFiles.set('doc:/bug-reports/index.json', '{"reports":[{"id":"x"}],"history":"no"}');
    expect(await loadQueue(2000)).toEqual({ reports: [], history: [] });
    expect([...mockFiles.keys()]).toEqual(['doc:/bug-reports/index.json']);

    // A part that cannot be written leaves nothing behind.
    expect(await queueReport(ID, parts([{ path: 'image/1', type: 'image/png', uri: 'cache:/gone.png' }]), false, 3000)).toBe(false);
    expect([...mockFiles.keys()]).toEqual(['doc:/bug-reports/index.json']);
  });
});

describe('sending', () => {
  const queue = async (test = false) => {
    mockFiles.set('cache:/shot.png', PNG);
    await queueReport(ID, parts([{ path: 'image/1', type: 'image/png', uri: 'cache:/shot.png' }]), test);
  };

  it('posts the parts in order, the report last', async () => {
    await queue();
    const calls = answer(() => 201);
    const progress: string[] = [];
    expect(await sendReport(ID, catalog, (done, total) => progress.push(`${done}/${total}`))).toBe('sent');
    expect(calls.map(call => call.url)).toEqual([`${INTAKE}/v1/bug/${ID}/log/manager`, `${INTAKE}/v1/bug/${ID}/image/1`, `${INTAKE}/v1/bug/${ID}/report`]);
    expect(calls[1]!.body).toBe(PNG);
    expect(calls[2]!.body).toBe(composeReport(DETAILS, PHONE));
    expect(progress).toEqual(['0/3', '1/3', '2/3']);
    expect((await loadQueue()).history.map(entry => entry.id)).toEqual([ID]);
    expect(await sendReport(ID, catalog)).toBe('refused');
  });

  it('keeps the report when the network or the intake is not there, and goes on later', async () => {
    await queue();
    let calls = answer(url => (url.endsWith('/image/1') ? new Error('offline') : 201));
    expect(await sendReport(ID, catalog)).toBe('later');
    expect(calls).toHaveLength(2);
    calls = answer(url => (url.endsWith('/report') ? 503 : 201));
    expect(await sendQueued(catalog)).toBe(0);
    expect(calls.map(call => call.url.split('/').slice(-2).join('/'))).toEqual(['image/1', `${ID}/report`]);
    answer(() => 410);
    expect(await sendReport(ID, catalog)).toBe('off');
    expect(await sendReport(ID, undefined)).toBe('later');
    answer(() => 201);
    expect(await sendQueued(catalog)).toBe(1);
    expect((await loadQueue()).reports).toEqual([]);
  });

  it('leaves out a refused attachment, gives up a refused report', async () => {
    await queue();
    const calls = answer(url => (url.endsWith('/image/1') ? 422 : url.endsWith('/report') ? 422 : 201));
    expect(await sendReport(ID, catalog)).toBe('refused');
    // The report went twice: as made, then without its head unit.
    expect(calls).toHaveLength(4);
    expect(await loadQueue()).toEqual({ reports: [], history: [] });
  });

  it('sends the report without its head unit to an intake from before that header', async () => {
    await queue();
    const calls = answer(url => (url.endsWith('/report') && calls.filter(call => call.url.endsWith('/report')).length === 1 ? 422 : 201));
    expect(await sendReport(ID, catalog)).toBe('sent');
    const reports = calls.filter(call => call.url.endsWith('/report')).map(call => String(call.body));
    expect(reports).toHaveLength(2);
    expect(reports[0]).toContain('\nHead unit: qnx6.5-x86\n');
    expect(reports[1]).toBe(reports[0]!.replace('Head unit: qnx6.5-x86\n', ''));
    expect(checkReport(reports[1]!, ID)).toBe('');
  });

  it('marks a test report, which only a development build sends', async () => {
    const dev = globalThis as unknown as { __DEV__: boolean };
    await queue(true);
    dev.__DEV__ = true;
    const calls = answer(() => 201);
    expect(await sendReport(ID, catalog)).toBe('sent');
    expect(calls.every(call => call.url.endsWith('?test=1'))).toBe(true);
    await queue(true);
    dev.__DEV__ = false;
    expect(await sendReport(ID, catalog)).toBe('refused');
    expect((await loadQueue()).reports).toEqual([]);
  });
});
