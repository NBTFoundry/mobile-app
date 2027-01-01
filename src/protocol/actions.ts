// SPDX-License-Identifier: MPL-2.0
/** One flow per action. The car confirms pairing, installs and uninstalls; the phone only follows. */
import { ProtocolError, fromAscii } from './bytes';
import { parseApps, parseAutostart, parseCrashes, parseKeys, parseManager, parseOk, parsePair, parseSettings, parseTheme,
  parseStatus, parseWake, type Autostart, type CarApp, type CarCrash, type CarKey, type CarManager, type CarTheme, type Setting,
  type Status, type StatusState, type WakeState } from './replies';
import { parseCompanion, type CompanionPage } from './companion';
import { keyAddBody, type DeveloperKey } from './developerKey';
import { parseSelfTest, type SelfTestReport } from './selfTest';
import { CarError, LinkError, type CarSession, type SavedReply } from './session';
import { pairBody, pairingCode } from './signing';

/** Set `cancelled` to stop following; the car keeps its own state. */
export type Cancel = { cancelled: boolean };
export type Wait = (ms: number) => Promise<void>;
export const realWait: Wait = ms => new Promise(resolve => setTimeout(resolve, ms));

export class StoppedFollowing extends Error {
  constructor() {
    super('stopped');
    this.name = 'StoppedFollowing';
  }
}

const TERMINAL: readonly StatusState[] = ['installed', 'removed', 'failed', 'cancelled', 'expired', 'paired',
  'key-added', 'key-removed', 'full'];
export const isTerminal = (state: StatusState) => TERMINAL.includes(state);

export type Follow = { onStatus: (status: Status) => void; cancel: Cancel; wait: Wait };

/** Polls lost in a row before the car counts as gone: an install keeps it busy for a while. */
const LOST_POLLS = 2;

/** Polls this key's last action until it ends, the deadline passes or the driver stops following. */
export async function followStatus(session: CarSession, follow: Follow, deadlineMs: number): Promise<Status> {
  const started = Date.now();
  for (;;) {
    const status = await pollStatus(session, follow, 1000);
    follow.onStatus(status);
    if (isTerminal(status.state)) return status;
    if (Date.now() - started > deadlineMs) {
      return { state: 'expired', message: 'No result from the car' };
    }
    await follow.wait(1000);
  }
}

/** One answer about this key's last action, past up to `LOST_POLLS` lost ones. */
async function pollStatus(session: CarSession, follow: Pick<Follow, 'cancel' | 'wait'>, pauseMs: number): Promise<Status> {
  for (let lost = 0; ;) {
    if (follow.cancel.cancelled) throw new StoppedFollowing();
    try {
      return parseStatus((await session.ok('/v1/status')).body);
    } catch (error) {
      if (!(error instanceof LinkError) || error.code === 'stopped' || ++lost > LOST_POLLS) throw error;
      await follow.wait(pauseMs);
    }
  }
}

export type PairResult = { bssid: string; address: string };

/** Proposes this key; the driver compares the digits and confirms on the car. */
export async function pairPhone(session: CarSession, name: string, publicKeyHex: string,
  onCode: (digits: string) => void, follow: Follow): Promise<PairResult | Status> {
  const response = await session.ok('/v1/pair', { kind: 'text', text: fromAscii(pairBody(name, publicKeyHex)) });
  const digits = parsePair(response.body);
  if (response.status !== 202 || !session.usedNonce
    || digits !== pairingCode(session.usedNonce, publicKeyHex)) {
    throw new ProtocolError('code-mismatch');
  }
  onCode(digits);
  const status = await followStatus(session, follow, 90_000);
  return status.state === 'paired' && status.car ? status.car : status;
}

export async function listApps(session: CarSession): Promise<CarApp[]> {
  return parseApps((await session.ok('/v1/apps')).body);
}

/** An application's log on the car: its output and how it started and ended. */
export function readAppLog(session: CarSession, app: string): Promise<SavedReply> {
  return session.download('/v1/logs/app', { kind: 'text', text: `${app}\n` }, `app-${app.toLowerCase()}`);
}

/** Empties an application's log on the car. */
export async function clearAppLog(session: CarSession, app: string): Promise<void> {
  parseOk((await session.ok('/v1/logs/clear', { kind: 'text', text: `${app}\n` })).body);
}

/** The iDrive processor's system log (`sloginfo`), its newest part. */
export function readSystemLog(session: CarSession): Promise<SavedReply> {
  return session.download('/v1/logs/system', { kind: 'text', text: '' }, 'idrive');
}

/** NBT Manager's own debug log (debug.log.1, then debug.log); empty while it is off. */
export function readManagerLog(session: CarSession): Promise<SavedReply> {
  return session.download('/v1/logs/manager', { kind: 'text', text: '' }, 'manager');
}

/** An unknown route: 404, or 400 from managers that refuse it while parsing the request. */
const unknownRoute = (error: unknown) => error instanceof CarError && (error.status === 404
  || error.status === 400 && (error.code === 'route' || error.code === 'invalid-request'));

/** The last self test's report (NBT Manager's docs/self-test.md); null from a manager without it. */
export async function readSelfTest(session: CarSession): Promise<SelfTestReport | null> {
  try {
    return parseSelfTest((await session.ok('/v1/selftest')).body);
  } catch (error) {
    if (unknownRoute(error)) return null;
    throw error;
  }
}

/** Crash reports on the car, newest first: all applications' (and NBT Manager's), or `app`'s;
 * null from a manager without them (PROTOCOL.md, "Crash reports"). */
export async function listCrashes(session: CarSession, app?: string): Promise<CarCrash[] | null> {
  try {
    return parseCrashes((await session.ok('/v1/crashes', { kind: 'text', text: app ? `${app}\n` : '' })).body);
  } catch (error) {
    if (unknownRoute(error)) return null;
    throw error;
  }
}

/** One crash report, saved as a file. */
export function readCrash(session: CarSession, crash: CarCrash): Promise<SavedReply> {
  return session.download('/v1/crashes/read', { kind: 'text', text: `${crash.app}\t${crash.slot}\n` },
    `crash-${crash.app}-${crash.slot}`);
}

/** Removes the crash reports on the car: all of them, or `app`'s. */
export async function clearCrashes(session: CarSession, app?: string): Promise<void> {
  parseOk((await session.ok('/v1/crashes/clear', { kind: 'text', text: app ? `${app}\n` : '' })).body);
}

export async function readSettings(session: CarSession, app: string): Promise<Setting[]> {
  return parseSettings((await session.ok('/v1/settings/read', { kind: 'text', text: `${app}\n` })).body);
}

/** Applied at once by the car, with no prompt there. */
export async function changeSetting(session: CarSession, app: string, key: string, value: string): Promise<void> {
  parseOk((await session.ok('/v1/settings/set', { kind: 'text', text: `${app}\t${key}\t${value}\n` })).body);
}

/** An application's phone page; null when it has none, or from a manager without them. */
export async function readCompanion(session: CarSession, app: string): Promise<CompanionPage | null> {
  try {
    return parseCompanion((await session.ok('/v1/companion', { kind: 'text', text: `${app}\n` })).body);
  } catch (error) {
    if (error instanceof CarError && (error.status === 404 || error.status === 400 && error.code === 'route')) {
      return null;
    }
    throw error;
  }
}

/** NBT Manager's own page (whether a self test runs, the button that starts one); null from a
 * manager without it (before 0.12.0: 400 for that id). */
export async function readManagerPage(session: CarSession): Promise<CompanionPage | null> {
  try {
    return parseCompanion((await session.ok('/v1/companion', { kind: 'text', text: 'manager\n' })).body);
  } catch (error) {
    if (error instanceof CarError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}

/** A tap on the page: the widget's id and value (empty for a button). */
export async function sendCompanionEvent(session: CarSession, app: string, id: string, value: string): Promise<void> {
  parseOk((await session.ok('/v1/companion/event', { kind: 'text', text: `${app}\t${id}\t${value}\n` })).body);
}

/** Start with the car; null from a manager without it (an older release). */
export async function readAutostart(session: CarSession, app: string): Promise<Autostart | null> {
  try {
    return parseAutostart((await session.ok('/v1/autostart', { kind: 'text', text: `${app}\n` })).body);
  } catch (error) {
    if (error instanceof CarError && (error.status === 404 || error.status === 400 && error.code === 'route')) {
      return null;
    }
    throw error;
  }
}

/** The theme the car's screen shows; null from a manager without the route. */
export async function readTheme(session: CarSession): Promise<CarTheme | null> {
  try {
    return parseTheme((await session.ok('/v1/theme')).body);
  } catch (error) {
    if (unknownRoute(error)) return null;
    throw error;
  }
}

/** The car's NBT Manager; null from a manager without the route, which reads releases only
 * up to NBTRLS2 (PROTOCOL.md, "Manager updates from a phone"). */
export async function readManager(session: CarSession): Promise<CarManager | null> {
  try {
    return parseManager((await session.ok('/v1/manager')).body);
  } catch (error) {
    if (unknownRoute(error)) return null;
    throw error;
  }
}

/** Applied at once by the car, with no prompt there; the pause stays until a start by hand. */
export async function changeAutostart(session: CarSession, app: string, on: boolean): Promise<void> {
  parseOk((await session.ok('/v1/autostart', { kind: 'text', text: `${app}\t${on ? 'on' : 'off'}\n` })).body);
}

export type PackageFile = { uri: string; size: number; sha256: string };
/** What is sent for a package: its file, or a patch of it, with `full` to get the file the car
 * asks for when it cannot use the patch. */
export type SentFile = PackageFile & { full?: () => Promise<PackageFile> };

/** Thrown by `full` when the package cannot be had (no internet): "Update all" goes on without it. */
export class NoPackage extends Error {
  constructor(readonly reason: unknown) { super('no package'); }
}
const LEFT_OUT: Status = { state: 'failed', message: 'No package' };

async function orFull(file: SentFile, send: (file: PackageFile) => Promise<Status>): Promise<Status> {
  const { full, ...sent } = file;
  const status = await send(sent);
  return status.state === 'full' && full ? send(await full()) : status;
}

/** Sends a package; the car reviews it and the driver confirms there. */
export const installPackage = (session: CarSession, file: SentFile,
  onProgress: (sent: number, total: number) => void, follow: Follow): Promise<Status> =>
  orFull(file, one => installOne(session, one, onProgress, follow));

async function installOne(session: CarSession, file: PackageFile,
  onProgress: (sent: number, total: number) => void, follow: Follow): Promise<Status> {
  let response;
  try {
    response = await session.ok('/v1/upload', { kind: 'file', ...file }, onProgress);
  } catch (error) {
    // The car turns a package it rejects away with 400; its status says why.
    if (!(error instanceof CarError) || error.status !== 400) throw error;
    const status = parseStatus((await session.ok('/v1/status')).body);
    if (status.state !== 'failed' && status.state !== 'full') throw error;
    follow.onStatus(status);
    return status;
  }
  const first = parseStatus(response.body);
  follow.onStatus(first);
  return followStatus(session, follow, 11 * 60_000);
}

export type RunHooks = {
  /** Package `index` (from 0) is about to be sent. */
  onStart: (index: number) => void;
  onProgress: (sent: number, total: number) => void;
  onStatus: (index: number, status: Status) => void;
  /** An update batch once every package was sent: its review on the car, then its installs. */
  onBatch?: (status: Status) => void;
};

/** A package of "Update all"; `app` names it in the car's batch result. */
export type RunFile = SentFile & { app?: string };

/** Sends one package of an update batch: `staged` once the car kept it, `failed` when it left
 * it out (the car checks it before the next one). */
async function stagePackage(session: CarSession, file: PackageFile,
  onProgress: (sent: number, total: number) => void, follow: Follow): Promise<Status> {
  let status: Status;
  try {
    status = parseStatus((await session.ok('/v1/upload', { kind: 'file', ...file }, onProgress)).body);
  } catch (error) {
    if (!(error instanceof CarError) || error.status !== 400) throw error;
    // Left out; the batch goes on (`staged`) or, after the last, is at its review (`verified`).
    const after = await pollStatus(session, follow, 500);
    if (!['failed', 'full', 'staged', 'verified'].includes(after.state)) throw error;
    follow.onStatus(after);
    return after.state === 'failed' || after.state === 'full' ? after : { state: 'failed', message: 'Package rejected' };
  }
  follow.onStatus(status);
  const started = Date.now();
  while (status.state === 'waiting') {
    if (follow.cancel.cancelled) throw new StoppedFollowing();
    if (Date.now() - started > 5 * 60_000) return { state: 'expired', message: 'No result from the car' };
    await follow.wait(500);
    status = await pollStatus(session, follow, 500); // one lost answer ended the whole batch
    follow.onStatus(status);
  }
  return status;
}

/** "Update all" as one batch (NBT Manager 0.34.0, PROTOCOL.md "Update batches"): every package
 * sent and checked first, one review on the car listing them all, then the car installs them.
 * Returns each package's outcome, in order. The car waits for as many as were announced: without
 * a package it asked for, `NoPackage` ends this batch and `installRun` announces the others. */
async function installBatch(session: CarSession, files: RunFile[], hooks: RunHooks,
  follow: Pick<Follow, 'cancel' | 'wait'>): Promise<Status[]> {
  const sent: Status[] = [];
  for (const [index, file] of files.entries()) {
    hooks.onStart(index);
    const { full } = file;
    const kept = full && (async () => {
      const whole = await full();
      files[index] = { ...whole, app: file.app }; // what a batch announced again sends
      return whole;
    });
    const status = await orFull({ ...file, full: kept }, one => stagePackage(session, one, hooks.onProgress,
      { ...follow, onStatus: s => hooks.onStatus(index, s) }));
    sent.push(status);
    // The last kept one opens the review (`verified`); anything else ends the batch.
    if (status.state !== 'staged' && status.state !== 'failed' && status.state !== 'verified') return sent;
  }
  const kept = sent.map(s => s.state !== 'failed');
  if (!kept.some(Boolean)) return sent;
  const end = await followStatus(session, { ...follow, onStatus: s => hooks.onBatch?.(s) }, 30 * 60_000);
  const notInstalled = end.state === 'failed' && end.message.startsWith('Not installed: ')
    ? end.message.slice('Not installed: '.length).split(', ') : null;
  return files.map((file, index) => {
    if (!kept[index]) return sent[index]!;
    if (end.state === 'installed') return end;
    if (end.state !== 'failed') return end; // left at its review, or no answer
    const failed = !notInstalled || !file.app || notInstalled.includes(file.app);
    return failed ? end : { state: 'installed', message: 'Update installed' };
  });
}

/** The batch announced for `files`; when the package of one cannot be had, announced again for the
 * others (PROTOCOL.md: a new announcement replaces a batch still receiving), until all that can be
 * sent are. */
async function batchWithout(session: CarSession, files: RunFile[], hooks: RunHooks,
  follow: Pick<Follow, 'cancel' | 'wait'>): Promise<Status[]> {
  const outcomes: Status[] = files.map(() => LEFT_OUT);
  let left = files.map((file, index) => ({ file, index }));
  for (;;) {
    const now = left;
    const sending = now.map(item => item.file);
    let at = 0;
    try {
      const ended = await installBatch(session, sending, {
        ...hooks,
        onStart: index => { at = index; hooks.onStart(now[index]!.index); },
        onStatus: (index, status) => hooks.onStatus(now[index]!.index, status),
      }, follow);
      ended.forEach((status, index) => { outcomes[now[index]!.index] = status; });
      // Ended early (no answer): the outcomes up to there.
      return ended.length < now.length ? outcomes.slice(0, now[ended.length - 1]!.index + 1) : outcomes;
    } catch (error) {
      if (!(error instanceof NoPackage)) throw error;
      left = now.map((item, index) => ({ ...item, file: sending[index]! })).filter((_, index) => index !== at);
      if (!left.length) return outcomes;
      await sendCompanionEvent(session, 'manager', 'update-batch', String(left.length));
    }
  }
}

/** "Update all": the packages one after the other, with one approval on the car (PROTOCOL.md,
 * "Update runs"). The car's NBT Manager is told how many follow; one before 0.32.0 does not know
 * of runs and reviews each. Returns each package's outcome, in order: a package the car fails to
 * install does not stop the others, nor does one that cannot be downloaded once the car asks for it
 * in its patch's place; a review the driver leaves, or no answer, does. */
export async function installRun(session: CarSession, all: RunFile[], hooks: RunHooks,
  follow: Pick<Follow, 'cancel' | 'wait'>): Promise<Status[]> {
  const files = [...all];
  if (files.length > 1) {
    // From 0.34.0 one batch; before, 400 for that id and a run of reviewed packages.
    const batch = await sendCompanionEvent(session, 'manager', 'update-batch', String(files.length))
      .then(() => true, error => {
        if (!(error instanceof CarError)) throw error;
        return false;
      });
    if (batch) return batchWithout(session, files, hooks, follow);
    await sendCompanionEvent(session, 'manager', 'update-all', String(files.length)).catch(error => {
      if (!(error instanceof CarError)) throw error;
    });
  }
  const outcomes: Status[] = [];
  for (const [index, file] of files.entries()) {
    let status: Status;
    // The car ends the package before (it restarts the application), then takes the next.
    for (let attempt = 0; ; attempt += 1) {
      hooks.onStart(index);
      try {
        status = await installPackage(session, file, hooks.onProgress,
          { ...follow, onStatus: s => hooks.onStatus(index, s) });
        break;
      } catch (error) {
        if (error instanceof NoPackage) { status = LEFT_OUT; break; }
        if (!(error instanceof CarError) || ![403, 409, 503].includes(error.status) || attempt >= 8) throw error;
        await follow.wait(1000);
      }
    }
    outcomes.push(status);
    if (status.state !== 'installed' && status.state !== 'failed') break;
  }
  return outcomes;
}

/** Asks the car to uninstall; the driver confirms there. */
export async function removeApp(session: CarSession, app: string, follow: Follow): Promise<Status> {
  const response = await session.ok('/v1/remove', { kind: 'text', text: `${app}\n` });
  follow.onStatus(parseStatus(response.body));
  return followStatus(session, follow, 2 * 60_000);
}

/** The developer keys the car trusts; null from a manager without them. */
export async function listKeys(session: CarSession): Promise<CarKey[] | null> {
  try {
    return parseKeys((await session.ok('/v1/keys')).body);
  } catch (error) {
    if (unknownRoute(error)) return null;
    throw error;
  }
}

/** Asks the car to trust a developer key; the driver checks the fingerprint and confirms there. */
export async function addKey(session: CarSession, name: string, key: DeveloperKey, follow: Follow): Promise<Status> {
  const response = await session.ok('/v1/keys/add', { kind: 'text', text: keyAddBody(name, key) });
  follow.onStatus(parseStatus(response.body));
  return followStatus(session, follow, 2 * 60_000);
}

/** Asks the car to forget a developer key; the driver confirms there. */
export async function removeKey(session: CarSession, id: string, follow: Follow): Promise<Status> {
  const response = await session.ok('/v1/keys/remove', { kind: 'text', text: `${id}\n` });
  follow.onStatus(parseStatus(response.body));
  return followStatus(session, follow, 2 * 60_000);
}

export async function wake(door: CarSession): Promise<WakeState> {
  try {
    return parseWake((await door.ok('/v1/wake', { kind: 'text', text: '' })).body);
  } catch (error) {
    if (error instanceof CarError && error.status === 429) return 'busy';
    throw error;
  }
}
