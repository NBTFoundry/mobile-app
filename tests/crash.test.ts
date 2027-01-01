// SPDX-License-Identifier: MPL-2.0
/** Crash report scrubbing, validation vectors, bounded outbox, detection and upload pacing. */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setConnection } from '../src/car/connection';
import {
  clearOutbox,
  dueReports,
  enqueueReport,
  isPaused,
  loadOutboxState,
  OUTBOX_MAX_AGE_MS,
  OUTBOX_MAX_BYTES,
  OUTBOX_MAX_FILES,
  PAUSE_410_MS,
  phoneTagKey,
  readQueuedReport,
  recordGone,
  retryDelayMs,
} from '../src/crash/outbox';
import { validateReport } from '../src/crash/report';
import { carTag, phoneCarTag, scrubReport } from '../src/crash/scrub';
import { acknowledgeCrashNotice, chooseCrashReports, collectFromCar, flushOutbox, followCrashUploads } from '../src/crash/upload';
import { CarError, type CarSession } from '../src/protocol/session';
import type { CarRecord } from '../src/store/cars';
import type { Catalog } from '../src/store/catalog';
import { keepCrashReports, markWhatsNewSeen, markCrashNoticeSeen } from '../src/store/preferences';
import { reserveUpload } from '../src/crash/budget';
import { noticeShown } from '../src/crash/policy';
import { WHATS_NEW_ID } from '../src/whatsNew';

const mockState = {
  files: new Map<string, string>(),
  updatesEnabled: true,
  fileReadHook: undefined as ((uri: string) => Promise<void>) | undefined,
  failWrites: false,
  appStateListener: undefined as ((state: string) => void) | undefined,
};

jest.mock('expo-file-system', () => {
  const joinPath = (parent: { uri: string } | string, name: string) =>
    `${typeof parent === 'string' ? parent : parent.uri}/${name}`;
  class Directory {
    uri: string;
    constructor(parent: { uri: string } | string, name: string) {
      this.uri = joinPath(parent, name);
    }
    get exists() { return true; }
    create() {}
    list() {
      const prefix = `${this.uri}/`;
      return [...mockState.files.keys()]
        .filter(uri => uri.startsWith(prefix))
        .map(uri => new File(uri));
    }
  }
  class File {
    uri: string;
    name: string;
    constructor(parent: { uri: string } | string, name?: string) {
      this.uri = name === undefined ? String(parent) : joinPath(parent, name);
      this.name = this.uri.split('/').pop() ?? '';
    }
    get exists() { return mockState.files.has(this.uri); }
    get size() { return Buffer.byteLength(mockState.files.get(this.uri) ?? ''); }
    async move(destination: File) { mockState.files.set(destination.uri, mockState.files.get(this.uri) ?? ''); mockState.files.delete(this.uri); this.uri = destination.uri; }
    delete() { mockState.files.delete(this.uri); }
    async text() { const text = mockState.files.get(this.uri) ?? ''; await mockState.fileReadHook?.(this.uri); return text; }
    async write(text: string) { if (mockState.failWrites) throw new Error('disk'); mockState.files.set(this.uri, text); }
  }
  return { Directory, File, Paths: { document: 'doc:', cache: 'cache:' } };
});

jest.mock('expo-updates', () => ({
  get isEnabled() { return mockState.updatesEnabled; },
}));

jest.mock('react-native', () => ({
  AppState: {
    addEventListener: (_: string, listener: (state: string) => void) => {
      mockState.appStateListener = listener;
      return { remove: () => { mockState.appStateListener = undefined; } };
    },
  },
}));

jest.mock('../modules/car-link', () => ({
  CarLink: {
    appVersion: () => ({ name: '0.4.0', code: 41 }),
    randomHex: (bytes: number) => '5a'.repeat(bytes),
    addListener: (_event: string, listener: (e: { state: 'connected' | 'lost' | 'released' }) => void) => {
      (globalThis as Record<string, unknown>).__crashNetListener = listener;
      return { remove: () => { delete (globalThis as Record<string, unknown>).__crashNetListener; } };
    },
  },
}));

jest.mock('../modules/device-key', () => ({ DeviceKey: {} }));

const VECTORS = join(__dirname, '../src/crash/vectors');
const INTAKE_URL = 'https://crash-intake-test.functions.fnc.fr-par.scw.cloud';

const makeCatalog = (crashIntake: string | null = INTAKE_URL): Catalog => ({
  schema: 1,
  generated: 1,
  fetchedAt: 1,
  ...(crashIntake ? { crashIntake } : {}),
  apps: [
    { id: 'doom', name: 'Doom', summary: 's', repo: 'NBTFoundry/nf-doom', license: 'MPL-2.0', category: 'game', releases: [] },
    { id: 'gauges', name: 'Gauges', summary: 's', repo: 'NBTFoundry/nf-gauges', license: 'MPL-2.0', category: 'tool', releases: [] },
  ],
} as unknown as Catalog);

const makeCar = (desk?: string): CarRecord => ({
  id: '0123456789abcdef',
  name: 'My car',
  ssid: 'BMW-Test',
  passphrase: 'pass',
  bssid: '02:11:22:33:44:55',
  address: '127.0.0.1:8080',
  keyAlias: 'car-0123456789abcdef',
  keyId: 'a'.repeat(64),
  protection: 'software',
  ...(desk ? { desk } : {}),
});

const sampleReport = (app: string, reportNum: string, version = '1.0.24', extra = ''): string => [
  'NBT Manager crash report',
  `Application: ${app}`,
  `Version: ${version}`,
  'Sequence: 1000024',
  `Report: ${reportNum}`,
  'Time: 2026-11-29 12:00:00',
  'Ended: ended by signal 11 (SIGSEGV, invalid memory access)',
  '',
  "Its output and its host's notes, the end of this run:",
  `[${app}] stage: run ${extra}`,
  `[${app}] FATAL sig=11 code=1 addr=0x10 pc=0x0804b120 stage=run`,
  '',
].join('\n');

const savedDev = (globalThis as { __DEV__?: boolean }).__DEV__;

beforeEach(async () => {
  mockState.files.clear();
  mockState.fileReadHook = undefined;
  mockState.failWrites = false;
  mockState.updatesEnabled = true;
  (globalThis as { __DEV__?: boolean }).__DEV__ = false;
  setConnection({ state: 'none' });
  await keepCrashReports(true);
  await markWhatsNewSeen(WHATS_NEW_ID);
  await markCrashNoticeSeen(1);
  await clearOutbox();
});

afterAll(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = savedDev;
  delete (globalThis as Record<string, unknown>).__crashNetListener;
});

describe('car tags', () => {
  const report = (extra: string) => `NBT Manager crash report\nApplication: doom\nVersion: 1.0.24\nReport: 1\n`
    + `Time: 2026-11-29 12:00:00\nEnded: ended by signal 11\n${extra}\nIts output and its host's notes, the end of this run:\n[doom] stage: run\n`;
  const id = '5f0c9a3e71d24b86a0e1f3c27d9b4e58';

  it('sends a hash of the manager\'s car id, never the id', () => {
    const text = scrubReport(report(`Car ID: ${id}\n`), '0.4.0', { phoneTag: 'phone-0123456789abcdef' })!;
    expect(text).toContain(`\nCar tag: ${carTag(id)}\n`);
    expect(carTag(id)).toMatch(/^car-[0-9a-f]{16}$/);
    expect(text).not.toContain(id);
    expect(text).not.toContain('Car ID');
  });

  it('keeps the head unit\'s build', () => {
    const text = scrubReport(report(`Firmware: NBTevo_Y21432J\nCar ID: ${id}\n`), '0.4.0')!;
    expect(text).toContain('\nFirmware: NBTevo_Y21432J\n');
    expect(validateReport(text)).toMatchObject({ ok: true });
  });

  it('uses the phone\'s tag without a valid car id, and ignores a tag the car wrote', () => {
    const phone = phoneCarTag('5a'.repeat(16), '0011223344556677');
    expect(phone).toMatch(/^phone-[0-9a-f]{16}$/);
    expect(phoneCarTag('5a'.repeat(16), '0011223344556678')).not.toBe(phone);
    expect(phoneCarTag('6b'.repeat(16), '0011223344556677')).not.toBe(phone);
    for (const extra of ['', 'Car ID: WBA8E9C50GK123456\n', 'Car tag: car-0000000000000000\n']) {
      const text = scrubReport(report(extra), '0.4.0', { phoneTag: phone })!;
      expect(text.match(/^Car tag: .*$/gm)).toEqual([`Car tag: ${phone}`]);
      expect(text).not.toContain('WBA8E9C50GK123456');
    }
    expect(scrubReport(report(''), '0.4.0')).not.toContain('Car tag');
  });

  it('keeps the phone\'s key until reports are turned off', async () => {
    const first = await phoneTagKey(() => 'ab'.repeat(16));
    expect(first).toBe('ab'.repeat(16));
    expect(await phoneTagKey(() => 'cd'.repeat(16))).toBe(first);
    await clearOutbox();
    expect(await phoneTagKey(() => 'cd'.repeat(16))).toBe('cd'.repeat(16));
    await expect(phoneTagKey(() => 'nothex')).resolves.toBe('cd'.repeat(16));
    await clearOutbox();
    await expect(phoneTagKey(() => 'nothex')).rejects.toThrow('crash-tag-key');
  });
});

describe('how a run ended', () => {
  // The manager's own texts (its tools/check_crash_rules.py reads them from its sources). One the
  // rules do not know drops the whole report: 15 s came with NBT Manager 0.60.9.
  it.each([
    "stopped: it did not signal ready (write 'R' to fd 3) within 5 s",
    "stopped: it did not signal ready (write 'R' to fd 3) within 15 s",
    'manager GUI not ready within 5 s',
    'manager GUI not ready within 15 s',
    'manager GUI start failed (I/O error)',
    'manager worker start failed (No such file or directory)',
  ])('sends a report that says "%s"', ending => {
    const raw = sampleReport('doom', '7').replace(/^Ended: .*$/m, `Ended: ${ending}`)
      .replace('[doom] stage: run ', ending.startsWith('manager') ? '$&' : `$&\n--- 2026-11-29 12:00:00 ${ending}`);
    const text = scrubReport(raw, '0.4.0')!;
    expect(text).toContain(`\nEnded: ${ending}\n`);
    if (!ending.startsWith('manager')) expect(text).toContain(`\n--- 2026-11-29 12:00:00 ${ending}\n`);
    expect(validateReport(text)).toMatchObject({ ok: true });
  });

  it('still drops a path in place of the error', () => {
    const raw = sampleReport('doom', '7').replace(/^Ended: .*$/m, 'Ended: manager GUI start failed (/home/me/x)');
    expect(scrubReport(raw, '0.4.0')).toBeNull();
  });
});

describe('scrub and validation vectors', () => {
  const scrubDir = join(VECTORS, 'scrub');
  const inputs = readdirSync(scrubDir).filter(f => f.endsWith('.in.txt')).sort();

  it.each(inputs)('scrubs %s identically to expected vector', name => {
    const raw = readFileSync(join(scrubDir, name), 'utf8');
    const expected = readFileSync(join(scrubDir, name.replace(/\.in\.txt$/, '.out.txt')), 'utf8');
    expect(scrubReport(raw, '0.4.0')).toBe(expected);
  });

  type ValidateCase = {
    name: string;
    accept: boolean;
    testMode?: boolean;
    allowedApps?: string[];
    text: string;
  };
  const cases = JSON.parse(readFileSync(join(VECTORS, 'validate/cases.json'), 'utf8')) as ValidateCase[];

  it.each(cases)('validates $name -> accept=$accept', item => {
    const res = validateReport(item.text, {
      requireScrubbed: true,
      allowedApps: item.allowedApps ? new Set(item.allowedApps) : undefined,
      testMode: item.testMode,
    });
    expect(res.ok).toBe(item.accept);
  });
});

describe('outbox bounds and lifecycle', () => {
  it('caps files at 20 and bytes at 1 MiB, deduplicates, and drops after 14 days', async () => {
    const baseNow = 1_700_000_000_000;
    const body = sampleReport('doom', '1');
    const scrubbed = scrubReport(body, '0.4.0')!;
    const first = await enqueueReport(scrubbed, 'doom', { now: baseNow });
    const dup = await enqueueReport(scrubbed, 'doom', { now: baseNow });
    expect(first.queued).toBe(true);
    expect(dup.queued).toBe(false);

    for (let i = 2; i <= 25; i++) {
      const r = scrubReport(sampleReport('doom', String(i)), '0.4.0')!;
      await enqueueReport(r, 'doom', { now: baseNow + i });
    }
    const state = await loadOutboxState(baseNow + 30);
    expect(state.items.length).toBe(OUTBOX_MAX_FILES);

    // Expired after > 14 days.
    const expired = await loadOutboxState(baseNow + OUTBOX_MAX_AGE_MS + 100);
    expect(expired.items.length).toBe(0);

    // Byte cap: enqueue 22 reports of ~48 KiB -> total size <= 1 MiB.
    await clearOutbox();
    const bigLine = 'x'.repeat(47_500);
    for (let i = 1; i <= 22; i++) {
      const big = scrubReport(sampleReport('doom', String(i), '1.0.24', bigLine), '0.4.0')!;
      await enqueueReport(big, 'doom', { now: baseNow + i });
    }
    const capped = await loadOutboxState(baseNow + 30);
    const total = capped.items.reduce((s, item) => s + item.size, 0);
    expect(total).toBeLessThanOrEqual(OUTBOX_MAX_BYTES);
    expect(capped.items.length).toBeLessThanOrEqual(OUTBOX_MAX_FILES);
  });

  it('computes exponential retry delays from 1h to 24h', () => {
    expect(retryDelayMs(1)).toBe(3_600_000);
    expect(retryDelayMs(2)).toBe(7_200_000);
    expect(retryDelayMs(3)).toBe(14_400_000);
    expect(retryDelayMs(4)).toBe(28_800_000);
    expect(retryDelayMs(5)).toBe(57_600_000);
    expect(retryDelayMs(6)).toBe(86_400_000);
    expect(retryDelayMs(9)).toBe(86_400_000);
  });
});

describe('car collection and upload pacing', () => {
  const makeSession = (
    reports: Map<string, string>,
    crashList: { app: string; slot: number; report: string; time: string; version: string; ended: string }[] | null,
  ) => ({
    ok: async (route: string) => {
      if (route === '/v1/crashes') {
        if (!crashList) throw new CarError(404, 'route');
        const lines = [
          `CRASHES\t${crashList.length}`,
          ...crashList.map(c => `${c.app}\t${c.slot}\t${c.report}\t${c.time}\t${c.version}\t${c.ended}`),
        ];
        return { status: 200, body: `${lines.join('\n')}\n` };
      }
      throw new Error(`unexpected ok route ${route}`);
    },
    download: async (route: string, body: { kind: string; text?: string }, saveAs: string) => {
      if (route !== '/v1/crashes/read') throw new Error(`unexpected download ${route}`);
      const [app, slot] = (body.text ?? '').trim().split('\t');
      const content = reports.get(`${app}/${slot}`) ?? '';
      const uri = `cache:/car-logs/${saveAs}.log`;
      mockState.files.set(uri, content);
      return { uri, size: content.length, tail: '' };
    },
  }) as unknown as CarSession;

  it('reads max 8 unseen reports, accepts noncatalog apps and skips seen reports, handles old managers', async () => {
    const reports = new Map<string, string>();
    const entries: { app: string; slot: number; version: string }[] = [
      { app: 'sideloaded', slot: 0, version: '1.0.0' },
      ...Array.from({ length: 5 }, (_, slot) => ({ app: 'doom', slot, version: '1.0.24' })),
      ...Array.from({ length: 4 }, (_, slot) => ({ app: 'gauges', slot, version: '0.2.0' })),
    ];
    const list = entries.map((e, i) => {
      const reportNum = String(i + 1);
      reports.set(`${e.app}/${e.slot}`, sampleReport(e.app, reportNum, e.version));
      return {
        app: e.app,
        slot: e.slot,
        report: reportNum,
        time: `2026-11-29 12:00:${String(i).padStart(2, '0')}`,
        version: e.version,
        ended: 'ended by signal 11',
      };
    });
    const car = makeCar();
    const session = makeSession(reports, list);
    const catalog = makeCatalog();

    // Older manager returns 404 -> returns 0 quietly.
    const oldSession = makeSession(reports, null);
    expect(await collectFromCar(car, oldSession, catalog, { phoneVersion: '0.4.0' })).toBe(0);

    // First session picks up 8 unseen reports, including the noncatalog app.
    const queued = await collectFromCar(car, session, catalog, { now: 1_700_000_000_000, phoneVersion: '0.4.0' });
    expect(queued).toBe(8);

    // Second session picks up the 2 remaining reports.
    const queued2 = await collectFromCar(car, session, catalog, { now: 1_700_000_000_100, phoneVersion: '0.4.0' });
    expect(queued2).toBe(2);

    // A manager without a car id: every report carries the phone's tag for this car, nothing else about it.
    const tag = phoneCarTag('5a'.repeat(16), car.id);
    const texts = [...mockState.files].filter(([k]) => /crash-outbox\/[0-9a-f]{64}\.txt$/.test(k)).map(([, v]) => String(v));
    expect(texts.length).toBe(10);
    for (const text of texts) expect(text).toContain(`\nCar tag: ${tag}\n`);
    expect([...mockState.files.keys()].filter(k => k.startsWith('cache:'))).toEqual([]);
  });

  it('handles 201, 4xx drop, 429/5xx backoff, 410 pause, 10/day cap, notice gate, opt-out, kit, and dev test mode', async () => {
    const now = 1_700_000_000_000;
    const catalog = makeCatalog();
    const savedFetch = global.fetch;
    let nextStatus = 201;
    const seenRequests: { url: string; body: string; headers: HeadersInit | undefined }[] = [];
    global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      seenRequests.push({ url: String(url), body: String(init?.body ?? ''), headers: init?.headers });
      return { status: nextStatus, ok: nextStatus < 300 } as Response;
    }) as unknown as typeof fetch;

    try {
      // 1. Notice not shown yet -> neither collects nor uploads.
      await markCrashNoticeSeen(0);
      const r1 = scrubReport(sampleReport('doom', '1'), '0.4.0')!;
      const q1 = await enqueueReport(r1, 'doom', { now });
      expect(await flushOutbox(catalog, now)).toBe(0);
      expect(seenRequests).toHaveLength(0);

      // 2. Kit build (!updates.isEnabled in non-dev) -> does not upload.
      await markWhatsNewSeen(WHATS_NEW_ID);
      await markCrashNoticeSeen(1);
      mockState.updatesEnabled = false;
      expect(await flushOutbox(catalog, now)).toBe(0);
      expect(seenRequests).toHaveLength(0);

      // 3. Production build + no crashIntake in catalog -> does not upload.
      mockState.updatesEnabled = true;
      expect(await flushOutbox(makeCatalog(null), now)).toBe(0);
      expect(seenRequests).toHaveLength(0);

      // 4. Connected to car Wi-Fi -> waits until off car Wi-Fi.
      setConnection({ state: 'connected', ssid: 'BMW', carId: '0123456789abcdef' });
      expect(await flushOutbox(catalog, now)).toBe(0);
      setConnection({ state: 'none' });

      // 5. Successful 201 upload.
      nextStatus = 201;
      expect(await flushOutbox(catalog, now)).toBe(1);
      expect(seenRequests).toHaveLength(1);
      expect(seenRequests[0]!.url).toBe(`${INTAKE_URL}/v1/report`);
      expect(await readQueuedReport(q1.sha256)).toBeNull();

      // 6. 422 permanent drop (not retried).
      const r2 = scrubReport(sampleReport('doom', '2'), '0.4.0')!;
      const q2 = await enqueueReport(r2, 'doom', { now });
      nextStatus = 422;
      expect(await flushOutbox(catalog, now)).toBe(0);
      expect(await readQueuedReport(q2.sha256)).toBeNull();

      // 7. 503 / 429 exponential backoff.
      const r3 = scrubReport(sampleReport('doom', '3'), '0.4.0')!;
      await enqueueReport(r3, 'doom', { now });
      nextStatus = 503;
      expect(await flushOutbox(catalog, now)).toBe(0);
      expect(await dueReports(now + 3_599_000)).toHaveLength(0);
      expect(await dueReports(now + 3_600_000)).toHaveLength(1);
      nextStatus = 429;
      expect(await flushOutbox(catalog, now + 3_600_000)).toBe(0);
      expect(await dueReports(now + 3_600_000 + 7_199_000)).toHaveLength(0);
      expect(await dueReports(now + 3_600_000 + 7_200_000)).toHaveLength(1);

      // 8. 410 pauses for 30 days and empties queue.
      nextStatus = 410;
      expect(await flushOutbox(catalog, now + 10_800_000)).toBe(0);
      const after410 = await loadOutboxState(now + 10_800_000);
      expect(after410.items).toHaveLength(0);
      expect(isPaused(after410, now + 10_800_000 + PAUSE_410_MS - 1)).toBe(true);
      expect(isPaused(after410, now + 10_800_000 + PAUSE_410_MS + 1)).toBe(false);

      // 9. 10/day cap.
      await clearOutbox();
      mockState.files.delete('doc:/crash-outbox/state.json');
      mockState.files.delete('doc:/crash-upload-budget.json');
      nextStatus = 201;
      for (let i = 10; i < 22; i++) {
        await enqueueReport(scrubReport(sampleReport('doom', String(i)), '0.4.0')!, 'doom', { now });
      }
      expect(await flushOutbox(catalog, now)).toBe(10);
      expect((await loadOutboxState(now)).items).toHaveLength(2);
      expect(await flushOutbox(catalog, now + 86_400_000)).toBe(2);

      // 10. Opt-out wipes queue at once.
      await enqueueReport(scrubReport(sampleReport('doom', '30'), '0.4.0')!, 'doom', { now });
      expect((await loadOutboxState(now)).items).toHaveLength(1);
      await chooseCrashReports(false);
      expect((await loadOutboxState(now)).items).toHaveLength(0);
      await chooseCrashReports(true);

      // 11. __DEV__ test mode posts to ?test=1 and accepts 'test' app.
      (globalThis as { __DEV__?: boolean }).__DEV__ = true;
      mockState.updatesEnabled = false;
      mockState.files.set('doc:/crash-test-intake.json', JSON.stringify({ url: INTAKE_URL, allowTestApp: true }));
      const testReport = scrubReport(sampleReport('test', '1', 'v1'), '0.4.0', { testMode: true })!;
      await enqueueReport(testReport, 'test', { test: true, now });
      const sentBefore = seenRequests.length;
      expect(await flushOutbox(undefined, now)).toBe(1);
      expect(seenRequests[sentBefore]!.url).toBe(`${INTAKE_URL}/v1/report?test=1`);

      // 12. followCrashUploads triggers on foreground and leaving car Wi-Fi.
      const stop = followCrashUploads(() => catalog);
      expect(mockState.appStateListener).toBeDefined();
      expect((globalThis as Record<string, unknown>).__crashNetListener).toBeDefined();
      await enqueueReport(scrubReport(sampleReport('test', '2', 'v1'), '0.4.0', { testMode: true })!, 'test', { test: true, now });
      mockState.appStateListener?.('active');
      await new Promise(resolve => setImmediate(resolve));
      stop();
    } finally {
      global.fetch = savedFetch;
    }
  });

  it('does not treat the general update notice as crash disclosure', async () => {
    await markCrashNoticeSeen(0);
    await markWhatsNewSeen(WHATS_NEW_ID);
    expect(noticeShown()).toBe(false);
    expect(await flushOutbox(makeCatalog())).toBe(0);
    expect(await acknowledgeCrashNotice()).toBe(true);
    expect(noticeShown()).toBe(true);
  });

  it('revokes delayed car reads even if the user enables sharing again', async () => {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const began = new Promise<void>(r => { started = r; });
    const real = makeSession(new Map([['doom/0', sampleReport('doom', '1')]]), []);
    const session = { download: async (...args: Parameters<CarSession['download']>) => {
      started(); await gate; return real.download(...args);
    } } as CarSession;
    const task = collectFromCar(makeCar(), session, makeCatalog(), { crashes: [
      { app: 'doom', slot: 0, report: '1', time: '2026-11-29 12:00:00', version: '1.0.24', ended: 'ended by signal 11' },
    ] });
    await began;
    await chooseCrashReports(false);
    await chooseCrashReports(true);
    release();
    expect(await task).toBe(0);
    expect((await loadOutboxState()).items).toHaveLength(0);
    expect([...mockState.files.keys()].filter(k => k.startsWith('cache:'))).toEqual([]);
  });

  it('does not fetch after opt-out during a file read', async () => {
    await enqueueReport(scrubReport(sampleReport('doom', '1'), '0.4.0')!, 'doom');
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const began = new Promise<void>(r => { started = r; });
    let reads = 0;
    mockState.fileReadHook = async uri => {
      if (uri.endsWith('.txt') && ++reads === 2) { mockState.fileReadHook = undefined; started(); await gate; }
    };
    const saved = global.fetch;
    const fetch = jest.fn(async () => ({ status: 201 }) as Response);
    global.fetch = fetch;
    try {
      const task = flushOutbox(makeCatalog());
      await began;
      await chooseCrashReports(false);
      release();
      await task;
      expect(fetch).not.toHaveBeenCalled();
      expect((await loadOutboxState()).items).toHaveLength(0);
    } finally { global.fetch = saved; }
  });

  it('aborts an active upload without recreating queued data', async () => {
    await enqueueReport(scrubReport(sampleReport('doom', '1'), '0.4.0')!, 'doom');
    let started!: () => void;
    const began = new Promise<void>(r => { started = r; });
    const saved = global.fetch;
    let signal: AbortSignal | undefined;
    global.fetch = jest.fn((_url, init) => new Promise<Response>((_resolve, reject) => {
      signal = init?.signal ?? undefined;
      signal?.addEventListener('abort', () => reject(new Error('aborted')));
      started();
    }));
    try {
      const task = flushOutbox(makeCatalog());
      await began;
      await chooseCrashReports(false);
      await task;
      expect(signal?.aborted).toBe(true);
      expect((await loadOutboxState()).items).toHaveLength(0);
      expect((await loadOutboxState()).sentCount).toBe(1);
    } finally { global.fetch = saved; }
  });

  it('reconciles lost/corrupt metadata and preserves the attempt budget', async () => {
    const now = Date.now();
    for (let i = 1; i <= 20; i++) await enqueueReport(scrubReport(sampleReport('doom', String(i)), '0.4.0')!, 'doom', { now });
    expect(await reserveUpload(now, () => true)).toBe(true);
    mockState.files.delete('doc:/crash-outbox/state.json');
    await enqueueReport(scrubReport(sampleReport('doom', '21'), '0.4.0')!, 'doom', { now });
    expect([...mockState.files.keys()].filter(k => k.endsWith('.txt'))).toHaveLength(1);
    expect((await loadOutboxState(now)).sentCount).toBe(1);
    mockState.files.set('doc:/crash-outbox/state.json', '{bad');
    await loadOutboxState(now);
    expect([...mockState.files.keys()].filter(k => k.endsWith('.txt'))).toHaveLength(0);
    expect((await loadOutboxState(now)).sentCount).toBe(1);
  });

  it('keeps a 410 pause when the pacing file is corrupt', async () => {
    const now = Date.now();
    await recordGone(now);
    mockState.files.set('doc:/crash-upload-budget.json', '{bad');
    const state = await loadOutboxState(now + 1000);
    expect(isPaused(state, now + 1000)).toBe(true);
    expect(isPaused(state, now + PAUSE_410_MS + 1)).toBe(false);
    expect(state.sentCount).toBe(10);
  });

  it('counts permanent refusals toward ten daily attempts', async () => {
    const now = Date.now();
    for (let i = 1; i <= 20; i++) await enqueueReport(scrubReport(sampleReport('doom', String(i)), '0.4.0')!, 'doom', { now });
    const saved = global.fetch;
    const fetch = jest.fn(async () => ({ status: 422 }) as Response);
    global.fetch = fetch;
    try {
      await flushOutbox(makeCatalog(), now);
      await flushOutbox(makeCatalog(), now);
      expect(fetch).toHaveBeenCalledTimes(10);
      expect((await loadOutboxState(now)).sentCount).toBe(10);
      await clearOutbox();
      expect((await loadOutboxState(now)).sentCount).toBe(10);
    } finally { global.fetch = saved; }
  });

  it('blocks sending and disclosure if persistence fails', async () => {
    await markCrashNoticeSeen(0);
    mockState.failWrites = true;
    expect(await acknowledgeCrashNotice()).toBe(false);
    expect(noticeShown()).toBe(false);
    mockState.failWrites = false;
    await acknowledgeCrashNotice();
    await enqueueReport(scrubReport(sampleReport('doom', '1'), '0.4.0')!, 'doom');
    mockState.failWrites = true;
    const saved = global.fetch;
    const fetch = jest.fn(); global.fetch = fetch;
    try { await flushOutbox(makeCatalog()); expect(fetch).not.toHaveBeenCalled(); }
    finally { global.fetch = saved; mockState.failWrites = false; }
  });

  it('ignores a late cancellation after re-enabling and requeuing the same report', async () => {
    const now = Date.now();
    const body = scrubReport(sampleReport('doom', '1'), '0.4.0')!;
    await enqueueReport(body, 'doom', { now });
    let rejectLater!: (reason: Error) => void;
    let started!: () => void;
    const began = new Promise<void>(r => { started = r; });
    const saved = global.fetch;
    global.fetch = jest.fn(() => new Promise<Response>((_resolve, reject) => {
      rejectLater = reject; started();
    }));
    try {
      const task = flushOutbox(makeCatalog(), now);
      await began;
      await chooseCrashReports(false);
      await chooseCrashReports(true);
      await enqueueReport(body, 'doom', { now });
      rejectLater(new Error('late abort'));
      await task;
      const state = await loadOutboxState(now);
      expect(state.items).toHaveLength(1);
      expect(state.items[0]!.attempts).toBe(0);
      expect(state.items[0]!.nextAttemptAt).toBe(now);
    } finally { global.fetch = saved; }
  });
});
