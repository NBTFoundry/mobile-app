// SPDX-License-Identifier: MPL-2.0
/**
 * Contract test: the app's TypeScript protocol, with a software key, against the real host
 * worker and door (scripts/host_car.py). Car-side confirmations come from the harness, as
 * the driver would give them on the car. Run: yarn test:contract
 */
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { addKey, changeAutostart, changeSetting, clearAppLog, clearCrashes, installPackage, listApps, listCrashes, listKeys, pairPhone,
  readAppLog, readAutostart, readCompanion, readCrash, readManager, readManagerPage, readSelfTest, readTheme, readSettings, readSystemLog, removeApp, removeKey,
  sendCompanionEvent, wake,
  type Follow } from '../src/protocol/actions';
import { readDeveloperKey } from '../src/protocol/developerKey';
import { listFiles, removeFile, sendFile } from '../src/protocol/files';
import { parsePackageHead } from '../src/protocol/packageHeader';
import { parsePatchHead } from '../src/protocol/patchHeader';
import { reachManager } from '../src/protocol/opening';
import { selfTestState } from '../src/protocol/selfTest';
import { CarError, CarSession } from '../src/protocol/session';
import { SoftwareKey } from '../tests/support/softwareKey';
import { nodeLink } from './nodeLink';

function check(condition: unknown, what: string): asserts condition {
  if (!condition) throw new Error(`contract failed: ${what}`);
  console.log(`ok - ${what}`);
}

const freePort = () => new Promise<number>(resolve => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const port = (server.address() as { port: number }).port;
    server.close(() => resolve(port));
  });
});

async function main() {
  const [port, doorPort] = [await freePort(), await freePort()];
  // Stands in for the car's sloginfo.
  const sloginfo = path.join(tmpdir(), `nbt-contract-sloginfo-${process.pid}`);
  writeFileSync(sloginfo, '#!/bin/sh\necho "slog: iDrive started"\n', { mode: 0o700 });
  // Where the manager leaves a phone's wish for a self test, for its screen.
  const selfTestMark = path.join(tmpdir(), `nbt-contract-selftest-${process.pid}`);
  const car = spawn('python3', [path.join(__dirname, 'host_car.py'), '--port', String(port), '--door-port', String(doorPort), ...(process.env.CONTRACT_VERBOSE ? ['--verbose'] : [])],
    { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, NBT_TEST_SLOGINFO: sloginfo, NBT_TEST_SELFTEST_START: selfTestMark } });
  const lines = createInterface({ input: car.stdout! })[Symbol.asyncIterator]();
  const next = async () => String((await lines.next()).value ?? '');
  let queue = Promise.resolve('');
  const driver = (command: string) => {
    queue = queue.then(async () => {
      car.stdin!.write(command + '\n');
      return (await next()).replace(/^= /, '');
    });
    return queue;
  };
  try {
    const ready = (await next()).split(' ');
    check(ready[0] === 'READY', 'the host car started');
    const [workerHost, doorHost] = [ready[1]!, ready[2]!];
    const key = new SoftwareKey();
    const wait = (ms: number) => new Promise<void>(r => setTimeout(r, Math.min(ms, 200)));
    const follow = (onStatus: Follow['onStatus'] = () => undefined): Follow => ({ cancel: { cancelled: false }, wait, onStatus });
    const worker = new CarSession(nodeLink, key, workerHost);
    const door = new CarSession(nodeLink, key, doorHost);

    check(await driver('PHONE OPEN') === 'OK', 'the car opens its pairing window');
    let shown = '';
    const paired = await pairPhone(worker, 'Contract phone', key.publicKey, digits => {
      shown = digits;
      void driver('confirm');
    }, follow());
    check(/^\d{6}$/.test(shown), 'the phone derived the six digits the car showed');
    check(!('state' in paired) && paired.bssid === '02:11:22:33:44:55' && paired.address === workerHost,
      'pairing returns the car identity and address');
    check((await listApps(worker)).length === 0, 'an empty car lists no applications');

    const other = new SoftwareKey();
    const stranger = new CarSession(nodeLink, other, workerHost);
    const refused = await listApps(stranger).catch(e => e);
    check(refused instanceof CarError && refused.status === 403, 'an unpaired key is refused');

    const file = await driver('pack test v1 1 bg|Background|red|red,blue');
    const bytes = readFileSync(file);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    let approved = false;
    let progress = 0;
    const installed = await installPackage(worker, { uri: pathToFileURL(file).href, size: statSync(file).size, sha256 },
      sent => (progress = sent), follow(status => {
        if (process.env.CONTRACT_VERBOSE) console.log(`  status ${status.state}: ${status.message}`);
        if (status.state === 'verified' && !approved) {
          approved = true;
          void driver('approve').then(reply => process.env.CONTRACT_VERBOSE && console.log(`  approve: ${reply}`));
        }
      }));
    check(progress === bytes.length, 'the upload reported its progress to the end');
    check(installed.state === 'installed', 'a package confirmed on the car is installed');
    const apps = await listApps(worker);
    check(apps.length === 1 && apps[0]!.id === 'test' && apps[0]!.sequence === '1', 'the car lists the installed application');

    check((await readSettings(worker, 'test'))[0]?.value === 'red', 'settings read the declared default');
    await changeSetting(worker, 'test', 'bg', 'blue');
    check((await readSettings(door, 'test'))[0]?.value === 'blue', 'a setting changes at once and the door sees it');
    const invalid = await changeSetting(worker, 'test', 'bg', 'green').catch(e => e);
    check(invalid instanceof CarError, 'an undeclared value is refused');
    const off = await readAutostart(worker, 'test');
    check(off?.on === false && !off.paused, 'Start with the car is off after install');
    await changeAutostart(door, 'test', true);
    check((await readAutostart(worker, 'test'))?.on === true, 'Start with the car switches on from the door');
    await changeAutostart(worker, 'test', false);
    check((await readAutostart(door, 'test'))?.on === false, 'and off from the worker');
    check(await readCompanion(worker, 'test') === null && await readCompanion(door, 'test') === null,
      'an application without a phone page has none, from either listener');
    const noPage = await sendCompanionEvent(door, 'test', 'go', '').catch(e => e);
    check(noPage instanceof CarError && noPage.status === 404, 'and takes no taps');

    const appLog = await readAppLog(door, 'test');
    check(appLog.size === 0 && appLog.tail === '', 'an application that never ran has an empty log');
    const systemLog = await readSystemLog(worker);
    check(systemLog.tail === 'slog: iDrive started\n' && readFileSync(new URL(systemLog.uri), 'ascii') === systemLog.tail,
      'the system log is saved to a file and its end shown');
    // The installed manager, from either listener. The host car's launcher is a stand-in that
    // lists no format, so an update from the phone can use NBTRLS1 only; its worker installs
    // packages as they are or compressed (NBTMGR2, as the host car's are).
    for (const session of [worker, door]) {
      const manager = await readManager(session);
      check(manager?.version === 'v1' && manager.sequence === '1' && manager.formats.join() === '1'
        && manager.packages.join() === '1,2' && manager.patches === true, 'the car names its manager and the formats it takes');
      // The host car reports no make and its Theme setting is Automatic: BMW's.
      check(await readTheme(session) === 'bmw', 'the car names the theme its screen shows');
      // No self test run on this car yet (Settings › Self test).
      const selfTest = await readSelfTest(session);
      check(selfTest !== null && 'none' in selfTest, 'the car says no self test has run yet');
    }
    // NBT Manager's own page: the open manager says no test runs and offers its start; the
    // door has no page, and refuses a start. The open manager takes one: it leaves the mark its
    // screen starts the test by.
    const managerPage = await readManagerPage(worker);
    const testState = managerPage && selfTestState(managerPage);
    check(!!testState && !testState.running && testState.canStart, 'the open manager says no self test runs');
    const doorPage = await readManagerPage(door);
    check(doorPage !== null && !doorPage.on, 'the door has no page for the manager');
    const closed = await sendCompanionEvent(door, 'manager', 'selftest-start', '').catch(e => e);
    check(closed instanceof CarError && closed.status === 409 && closed.code === 'manager-closed',
      'the door starts no self test: App Manager is closed');
    await sendCompanionEvent(worker, 'manager', 'selftest-start', '');
    check(readFileSync(selfTestMark, 'ascii') === '1', 'the open manager takes a self test start for its screen');
    rmSync(selfTestMark);
    await clearAppLog(door, 'test');
    check((await readAppLog(worker, 'test')).size === 0, 'an application log is cleared');
    const unknown = await readAppLog(worker, 'missing').catch(e => e);
    check(unknown instanceof CarError && unknown.status === 400, 'an unknown application has no log');

    // Crash reports (none on a car where nothing crashed), from either listener.
    for (const session of [worker, door]) {
      const crashes = await listCrashes(session);
      check(crashes !== null && crashes.length === 0, 'the car lists no crash reports');
      check((await listCrashes(session, 'test'))?.length === 0, 'nor any of an application');
    }
    const noReport = await readCrash(worker, { app: 'test', slot: 0, report: '1', time: '', version: '', ended: '' })
      .catch(e => e);
    check(noReport instanceof CarError && noReport.status === 409, 'an empty slot has no report');
    await clearCrashes(door);
    await clearCrashes(worker, 'test');
    check((await listCrashes(worker))?.length === 0, 'crash reports are cleared');

    // An application's files (bridge 1.5): sent, listed and deleted with no prompt on the car.
    const gamesPackage = await driver('pack games v1 1 files=sfc,smc|1|4');
    const gamesBytes = readFileSync(gamesPackage);
    let gamesApproved = false;
    const games = await installPackage(worker, { uri: pathToFileURL(gamesPackage).href, size: gamesBytes.length,
      sha256: createHash('sha256').update(gamesBytes).digest('hex') }, () => undefined, follow(status => {
      if (status.state === 'verified' && !gamesApproved) {
        gamesApproved = true;
        void driver('approve');
      }
    }));
    check(games.state === 'installed', 'an application that takes files is installed');
    const empty = await listFiles(worker, 'games');
    check(empty.count === 0 && empty.files.length === 0 && empty.extensions.join() === 'sfc,smc'
      && empty.largest === 1048576 && empty.quota === 4194304 && empty.free > 0, 'its files list its policy and no files');
    const none = await listFiles(worker, 'test').catch(e => e);
    check(none instanceof CarError && none.status === 404 && none.code === 'app', 'an application without files has none');
    const rom = path.join(tmpdir(), `nbt-contract-${process.pid}.sfc`);
    writeFileSync(rom, Buffer.alloc(3000, 7));
    const romFile = { uri: pathToFileURL(rom).href, size: 3000, sha256: createHash('sha256').update(readFileSync(rom)).digest('hex') };
    let sent = 0;
    await sendFile(worker, 'games', 'Game One.sfc', romFile, n => (sent = n));
    check(sent === 3000, 'a file is sent to the end');
    const one = await listFiles(worker, 'games');
    check(one.count === 1 && one.used === 3000 && one.files[0]?.name === 'Game One.sfc' && one.files[0]?.size === 3000,
      'the car lists the file it stored');
    const wrongType = await sendFile(worker, 'games', 'notes.txt', romFile, () => undefined).catch(e => e);
    check(wrongType instanceof CarError && wrongType.status === 400 && wrongType.code === 'type',
      'a file of a type the application does not take is refused');
    const big = path.join(tmpdir(), `nbt-contract-${process.pid}-big.sfc`);
    writeFileSync(big, Buffer.alloc(1048577, 1));
    const tooBig = await sendFile(worker, 'games', 'Big.sfc', { uri: pathToFileURL(big).href, size: 1048577,
      sha256: createHash('sha256').update(readFileSync(big)).digest('hex') }, () => undefined).catch(e => e);
    check(tooBig instanceof CarError && tooBig.status === 413 && tooBig.code === 'size',
      'a file larger than the application allows is refused before its bytes');
    rmSync(rom);
    rmSync(big);
    await removeFile(worker, 'games', 'Game One.sfc');
    check((await listFiles(worker, 'games')).count === 0, 'a file is deleted at once');
    const gone = await removeFile(worker, 'games', 'Game One.sfc').catch(e => e);
    check(gone instanceof CarError && gone.status === 404 && gone.code === 'missing', 'a file already deleted is missing');
    let gamesAsked = false;
    const gamesRemoved = await removeApp(worker, 'games', follow(status => {
      if (status.state === 'waiting' && !gamesAsked) {
        gamesAsked = true;
        void driver('confirm');
      }
    }));
    check(gamesRemoved.state === 'removed', 'the application that takes files is uninstalled');

    // Patches: one the car can use installs like its package; for another, the car asks for the
    // package, which the phone sends in the same action.
    const packages: string[] = [];
    for (const n of [1, 2, 3]) packages.push(await driver(`pack patched v${n} ${n}`));
    const sentFile = (name: string) => ({ uri: pathToFileURL(name).href, size: statSync(name).size,
      sha256: createHash('sha256').update(readFileSync(name)).digest('hex') });
    const update = async (name: string, full?: string) => {
      const states: string[] = [];
      let asked = 0;
      let approved = false;
      const end = await installPackage(worker, { ...sentFile(name),
        ...(full ? { full: async () => { asked += 1; return sentFile(full); } } : {}) }, () => undefined, follow(status => {
        if (states[states.length - 1] !== status.state) states.push(status.state);
        if (status.state === 'verified' && !approved) {
          approved = true;
          void driver('approve');
        }
      }));
      return { state: end.state, message: end.message, asked, version: (await listApps(worker)).find(a => a.id === 'patched')?.version, states };
    };
    check((await update(packages[0]!)).version === 'v1', 'the application to patch is installed');
    const patch12 = await driver(`patch ${packages[0]} ${packages[1]}`);
    const patch23 = await driver(`patch ${packages[1]} ${packages[2]}`);
    const patchHead = readFileSync(patch12);
    const made = parsePatchHead(patchHead.subarray(0, 4096), patchHead.length);
    const inside = parsePackageHead(patchHead.subarray(made.headAt, 4096), statSync(packages[1]!).size);
    check(made.app === 'patched' && made.version === 'v2' && !made.whole && inside.version === 'v2'
      && inside.payloadSha256 === made.sha256, 'the phone reads a patch and the package it gives');
    // The stand-in application cannot start here: once approved, the car restores the one before.
    const restored = 'Update failed; previous application restored';
    const patched = await update(patch12, packages[1]);
    check(patched.states.includes('verified') && patched.message === restored && patched.asked === 0,
      'a patch is reviewed and installed as its package is');
    const refusedPatch = await update(patch23);
    check(refusedPatch.state === 'full' && !refusedPatch.states.includes('verified') && refusedPatch.version === 'v1',
      'a patch for another version changes nothing and asks for the package');
    const replaced = await update(patch23, packages[2]);
    check(replaced.asked === 1 && replaced.states.includes('verified') && replaced.message === restored,
      'the package sent in its place is reviewed and installed');
    let patchedAsked = false;
    await removeApp(worker, 'patched', follow(status => {
      if (status.state === 'waiting' && !patchedAsked) {
        patchedAsked = true;
        void driver('confirm');
      }
    }));

    // Developer keys: listed from either listener, added and removed only once the driver confirms.
    check((await listKeys(door))?.length === 0, 'the car trusts no developer key yet');
    const developer = readDeveloperKey(generateKeyPairSync('rsa', { modulusLength: 3072 })
      .publicKey.export({ type: 'spki', format: 'pem' }) as string);
    const declinedKey = await addKey(worker, 'Contract dev', developer, follow(status => {
      if (status.state === 'waiting') void driver('decline');
    }));
    check(declinedKey.state === 'cancelled' && (await listKeys(worker))?.length === 0, 'a key declined on the car is not added');
    let keyAsked = false;
    const added = await addKey(worker, 'Contract dev', developer, follow(status => {
      if (status.state === 'waiting' && !keyAsked) {
        keyAsked = true;
        void driver('confirm');
      }
    }));
    const keys = await listKeys(door);
    check(added.state === 'key-added' && keys?.length === 1 && keys[0]?.id === developer.id
      && keys[0]?.name === 'Contract dev', 'a key confirmed on the car is listed with its id and name');
    const twice = await addKey(worker, 'Again', developer, follow(() => undefined)).catch(e => e);
    check(twice instanceof CarError && twice.status === 409, 'the same key is not added twice');
    keyAsked = false;
    const keyRemoved = await removeKey(worker, developer.id, follow(status => {
      if (status.state === 'waiting' && !keyAsked) {
        keyAsked = true;
        void driver('confirm');
      }
    }));
    check(keyRemoved.state === 'key-removed' && (await listKeys(worker))?.length === 0, 'a removed key is no longer listed');

    check(await driver('SET manager phone_open off') === 'OK', 'Open from phone is switched off at the car');
    check(await wake(door) === 'off', 'the door answers off while Open from phone is off');
    check(await driver('SET manager phone_open on') === 'OK', 'Open from phone is switched on at the car');
    check(await wake(door) === 'opening', 'the door accepts a wake request');
    const reached = await reachManager(worker, door, () => undefined, { cancelled: false }, wait);
    check(reached === worker, 'an open manager is reached directly');

    const declined = await removeApp(worker, 'test', follow(status => {
      if (status.state === 'waiting') void driver('decline');
    }));
    check(declined.state === 'cancelled', 'an uninstall declined on the car is reported as cancelled');
    let asked = false;
    const removed = await removeApp(worker, 'test', follow(status => {
      if (status.state === 'waiting' && !asked) {
        asked = true;
        void driver('confirm');
      }
    }));
    check(removed.state === 'removed', 'an uninstall confirmed on the car removes the application');
    check((await listApps(worker)).length === 0, 'the car no longer lists it');

    check((await driver(`PHONE FORGET ${key.keyId}`)) === 'OK', 'the car forgets the phone');
    const revoked = await listApps(worker).catch(e => e);
    check(revoked instanceof CarError && revoked.status === 403, 'a forgotten phone is refused');
    console.log('contract: all checks passed against the host worker');
  } finally {
    car.stdin!.end('quit\n');
    await new Promise(resolve => car.on('close', resolve));
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
