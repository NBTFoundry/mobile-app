// SPDX-License-Identifier: MPL-2.0
/** Update and Update all with patches: the package follows, in the same action, when the car cannot use one. */
import { install, installAll } from '../src/car/installs';
import type { CarRecord } from '../src/store/cars';
import type { LibraryEntry } from '../src/store/library';

const sent: string[] = [];
const details: string[] = [];
const steps: string[] = [];
let answers: Record<string, string> = {};
let live: { patches?: boolean } | undefined = { patches: true };
let offline: string[] = [];
let ended: { phase: string; detail: string } | undefined;

jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));
jest.mock('../src/car/nativeLink', () => ({ KeyError: class extends Error {} }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('../src/i18n', () => ({ t: (key: string) => key, tn: (key: string) => key }));
jest.mock('../src/car/networkHold', () => ({ releaseAfterInstall: () => false }));
jest.mock('../src/car/transport', () => ({
  onCarNetwork: async (car: unknown, run: (car: unknown) => unknown) => { steps.push('join'); return run(car); },
  releaseCarWifi: jest.fn(),
}));
jest.mock('../src/store/activity', () => ({
  updateActivity: (_id: number, change: { detail?: string }) => { if (change.detail) details.push(change.detail); },
}));
jest.mock('../src/car/operations', () => {
  const follow = () => ({ cancel: { cancelled: false }, wait: async () => undefined, onStatus: () => undefined });
  return {
    act: async (_car: string, _title: string, _detail: string, run: (id: number, cancel: { cancelled: boolean }) => Promise<unknown>) =>
      ended = await run(1, { cancelled: false }) as typeof ended,
    anyListener: async () => ({}), follow, reachWorker: async () => ({}), remember: async () => undefined,
    managerAction: async (_c: unknown, _i: number, _k: unknown, run: (worker: unknown) => Promise<{ state: string }>) => {
      const value = await run({});
      return { value, phase: value.state === 'installed' ? 'done' : 'failed', detail: '' };
    },
  };
});
type File = { sha256: string; full?: () => Promise<File> };
type Hooks = { onStart: (i: number) => void; onStatus: (i: number, s: { state: string; message: string }) => void };
jest.mock('../src/protocol/actions', () => {
  // The car's answer to each file sent; a patch it asks the package for is followed by it.
  const send = async (file: File, onStatus: (s: { state: string; message: string }) => void): Promise<{ state: string; message: string }> => {
    sent.push(file.sha256);
    const status = { state: answers[file.sha256] ?? 'installed', message: 'm' };
    onStatus(status);
    return status.state === 'full' && file.full ? send(await file.full(), onStatus) : status;
  };
  class NoPackage extends Error {}
  return {
    NoPackage, readManager: async () => live, realWait: async () => undefined, StoppedFollowing: class extends Error {},
    installPackage: (_s: unknown, file: File, _p: unknown, f: { onStatus: () => void }) => send(file, f.onStatus),
    installRun: async (_s: unknown, files: File[], hooks: Hooks) => {
      const out = [];
      for (const [i, file] of files.entries()) { hooks.onStart(i); out.push(await send(file, s => hooks.onStatus(i, s)).catch(error => {
        if (error instanceof NoPackage) return { state: 'failed', message: 'none' };
        throw error;
      })); }
      return out;
    },
  };
});
jest.mock('../src/store/downloads', () => ({
  fetchFull: async (entry: LibraryEntry, onFraction: (f: number) => void) => {
    steps.push(`download ${entry.info.app}`);
    onFraction(0.5);
    if (offline.includes(entry.info.app)) throw new Error(`offline ${entry.info.app}`);
    const { patch: _patch, ...full } = entry;
    return full;
  },
}));
jest.mock('../src/store/library', () => ({
  LibraryError: class extends Error {},
  appLabel: (app: string) => app,
  heldFile: (e: LibraryEntry) => ({ uri: 'u', size: e.size, sha256: e.patch?.sha256 ?? e.sha256 }),
}));

const entry = (app: string, from?: string): LibraryEntry => ({ sha256: `${app}-full`, fileName: app, size: 1, addedAt: 0,
  info: { app, version: '2', sequence: '2', compat: '', payloadSize: 0, payloadSha256: '', settings: [] },
  ...(from ? { patch: { sha256: `${app}-patch`, size: 1, from, unit: '', compat: '', full: {} as never } } : {}) });
const car = { name: 'c', manager: { version: '1', sequence: '1', formats: [3], packages: [1, 2], patches: true },
  apps: ['doom', 'snake', 'clock'].map(id => ({ id, version: '1', sequence: '1', running: false })) } as unknown as CarRecord;

beforeEach(() => { sent.length = 0; details.length = 0; steps.length = 0; answers = {}; live = { patches: true }; offline = []; });

it('sends the patch alone when the car takes it', async () => {
  expect(await install(car, entry('doom', '1'))).toMatchObject({ value: { state: 'installed' } });
  expect(sent).toEqual(['doom-patch']);
  expect(steps).toEqual(['join']);
});

it('downloads and sends the package in the same action when the car asks for it', async () => {
  answers = { 'doom-patch': 'full' };
  expect(await install(car, entry('doom', '1'))).toMatchObject({ value: { state: 'installed' } });
  expect(sent).toEqual(['doom-patch', 'doom-full']);
  expect(steps).toEqual(['join', 'download doom']);
  expect(details.slice(0, 5)).toEqual(['op.sending', 'store.downloading', 'store.downloading', 'op.sending', 'status.installed']);
});

it('downloads the package before joining a car the patch is not for', async () => {
  await install(car, entry('doom', '0.9'));
  expect(steps).toEqual(['download doom', 'join']);
  expect(sent).toEqual(['doom-full']);
});

it('sends the package to a car whose NBT Manager no longer takes patches', async () => {
  live = {};
  await install(car, entry('doom', '1'));
  expect(sent).toEqual(['doom-full']);
  live = undefined; // not read: what it said last
  sent.length = 0;
});

it('does the same for each package of Update all', async () => {
  answers = { 'snake-patch': 'full' };
  await installAll(car, [entry('doom', '1'), entry('snake', '1'), entry('clock', '0.5')]);
  expect(steps).toEqual(['download clock', 'join', 'download snake']);
  expect(sent).toEqual(['doom-patch', 'snake-patch', 'snake-full', 'clock-full']);
  sent.length = 0;
  live = {};
  await installAll(car, [entry('doom', '1'), entry('snake')]);
  expect(sent).toEqual(['doom-full', 'snake-full']);
});

describe('Update all without internet', () => {
  const three = () => [entry('doom', '1'), entry('snake', '1'), entry('clock', '0.5')];

  it('leaves out what it cannot download before joining the car, and sends the others', async () => {
    offline = ['clock'];
    await installAll(car, three());
    expect(steps).toEqual(['download clock', 'join']);
    expect(sent).toEqual(['doom-patch', 'snake-patch']);
    expect(ended).toMatchObject({ phase: 'failed', detail: 'op.updateAllPartial op.updateAllFailed error.unknown' });
  });

  it('goes on after a patch the car cannot use', async () => {
    offline = ['doom'];
    answers = { 'doom-patch': 'full' };
    await installAll(car, [entry('doom', '1'), entry('snake', '1')]);
    expect(sent).toEqual(['doom-patch', 'snake-patch']);
    expect(ended).toMatchObject({ phase: 'failed', value: { state: 'installed' } });
  });

  it('does the same on a car that takes no patches any more', async () => {
    offline = ['snake'];
    live = {};
    await installAll(car, [entry('doom', '1'), entry('snake', '1')]);
    expect(sent).toEqual(['doom-full']);
  });

  it('says why when nothing can be sent', async () => {
    offline = ['doom', 'clock'];
    await expect(installAll(car, [entry('doom', '0.5'), entry('clock', '0.5')])).rejects.toThrow('offline doom');
    expect(steps).toEqual(['download doom', 'download clock']);
    answers = { 'doom-patch': 'full' };
    await expect(installAll(car, [entry('doom', '1'), entry('clock', '0.5')])).rejects.toThrow('offline');
  });
});
