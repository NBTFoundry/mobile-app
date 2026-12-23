// SPDX-License-Identifier: MPL-2.0
import {
  LOG_LINES, addLine, carScreenOf, cleanupCandidates, updatedKey, connectError, initialState, logText, overall, reduce, started, working,
  type InstallerState,
} from '../src/installer/state';
import type { InstallerEvent, ThirdPartyItem } from '../modules/car-install';

const run = (state: InstallerState, events: InstallerEvent[]) =>
  events.reduce((s, e, i) => reduce(s, e, i), state);

describe('installer state', () => {
  it('waits for the user before enabling SSH, then connects', () => {
    let state = started(initialState(['ready']));
    state = run(state, [
      { type: 'message', text: 'Connecting over SSH…' },
      { type: 'phase', index: 0, count: 3, label: 'Opening the SSH connection', bytes: 0 },
      { type: 'confirmActivation', host: '169.254.199.119:22', hint: 'not reachable' },
    ]);
    expect(state.ask).toEqual({ host: '169.254.199.119:22', hint: 'not reachable' });
    expect(state.connected).toBe(false);
    state = run(state, [{ type: 'connected' }, { type: 'target', ok: true }]);
    expect(state.ask).toBeUndefined();
    expect(state.connected && state.target).toBe(true);
    expect(state.phase).toBeUndefined();
    expect(state.result).toBe('Connected.');
  });

  it('keeps the head unit the core read, NBT Evo when it names none', () => {
    const ready = (event: InstallerEvent) => run(started(initialState()), [{ type: 'connected' }, event]);
    expect(ready({ type: 'target', ok: true, platform: 'qnx6.5-x86' }).platform).toBe('qnx6.5-x86');
    expect(ready({ type: 'target', ok: true }).platform).toBeUndefined();
    expect(ready({ type: 'target', ok: false, platform: 'qnx6.5-x86' }).platform).toBeUndefined();
    expect(ready({ type: 'target', ok: true, platform: 'QNX x86' }).platform).toBeUndefined();
    // A new connection forgets it.
    expect(started(ready({ type: 'target', ok: true, platform: 'qnx6.5-x86' })).platform).toBeUndefined();
  });

  it('asks about the display test picture, and forgets the question on the next run or connection', () => {
    const unit = run(started(initialState()), [{ type: 'connected' }, { type: 'target', ok: true, platform: 'qnx6.5-x86' }]);
    const offered = run(working(unit), [
      { type: 'display', next: 'picture' }, { type: 'toolFinished', ok: true, text: 'Completed.' },
    ]);
    expect(offered.display).toBe('picture');
    expect(offered.busy).toBe(false);
    // Show the test picture: the question goes while it runs, then the core asks what was seen.
    const shown = working(offered);
    expect(shown.display).toBeUndefined();
    expect(run(shown, [{ type: 'display', next: 'seen' }, { type: 'toolFinished', ok: true, text: 'Completed.' }]).display)
      .toBe('seen');
    expect(started(offered).display).toBeUndefined();
    // Anything else from a newer core asks nothing.
    expect(run(unit, [{ type: 'display', next: 'later' } as unknown as InstallerEvent]).display).toBeUndefined();
  });

  it('keeps the car screen setting through tools, and forgets it on a new connection or disconnect', () => {
    const unit = run(started(initialState()), [
      { type: 'connected' }, { type: 'target', ok: true, platform: 'qnx6.5-x86' },
      { type: 'carScreen', state: 'failed', version: '0.49.0', reason: 'no layer', text: 'Car screen: failed.' },
    ]);
    expect(unit.carScreen).toEqual({ state: 'failed', version: '0.49.0' });
    // Try again: the setting after it, and the restart it needs.
    const retried = run(working(unit), [
      { type: 'carScreen', state: 'trying', version: '0.49.0', text: 'Car screen: being opened.' },
      { type: 'restartNeeded' }, { type: 'toolFinished', ok: true, text: 'Completed.' },
    ]);
    expect(retried.carScreen).toEqual({ state: 'trying', version: '0.49.0' });
    expect(retried.restart).toBe(true);
    expect(run(working(retried), [{ type: 'toolFinished', ok: true, text: 'Completed.' }]).carScreen?.state).toBe('trying');
    expect(started(retried).carScreen).toBeUndefined();
    expect(run(retried, [{ type: 'finished', text: 'Disconnected.' }]).carScreen).toBeUndefined();
  });

  it('keeps the coding hint the core gives instead of reading the coding, until the next connection', () => {
    const unknown = { type: 'coding', known: false, coded: false, codable: false, restorable: false, changed: false, dismissible: false } as const;
    const hint = 'On the NBT, iDrive shows App Manager only when module HU_NBT is coded for apps.';
    const original = run(started(initialState()), [
      { type: 'connected' }, unknown, { type: 'message', text: hint }, { type: 'target', ok: true, platform: 'qnx6.5-x86' },
    ]);
    expect(original.codingHint).toBe(true);
    expect(original.log.map(l => l.text)).toContain(hint);
    // iDrive loaded the plugin: no hint. A coding the core read (NBT Evo) has its own panel.
    expect(run(started(initialState()), [{ type: 'connected' }, unknown, { type: 'target', ok: true }]).codingHint).toBe(false);
    const evo = run(started(initialState()), [{ type: 'connected' }, { ...unknown, known: true }, { type: 'message', text: 'Code HU_NBT.' }]);
    expect(evo.codingHint).toBe(false);
    const entryNav2 = run(started(initialState()), [{ type: 'connected' }, unknown,
      { type: 'message', text: 'On the EntryNav2, iDrive shows App Manager only when the head unit is coded for apps: REMOTE_HMI.' }]);
    expect(entryNav2.codingHint).toBe(true);
    expect(started(original).codingHint).toBe(false);
    expect(run(original, [{ type: 'finished', text: 'Disconnected.' }]).codingHint).toBe(false);
    expect(updatedKey('qnx6.5-x86')).toBe('installer.updatedOriginal');
    expect(updatedKey(undefined)).toBe('installer.updated');
    expect(run(working(original), [{ type: 'updateFinished', ok: true }]).result).toContain('Multimedia');
  });

  it('reads only the car screen states it knows, without control characters', () => {
    expect(carScreenOf({ state: 'on', version: '0.49.0' })).toEqual({ state: 'on' });
    expect(carScreenOf({ state: 'off' })).toEqual({ state: 'off' });
    expect(carScreenOf({ state: 'trying', version: ' 0.49.0\u001b[2J ' })).toEqual({ state: 'trying', version: '0.49.0[2J' });
    expect(carScreenOf({ state: 'failed', version: 'v'.repeat(80) })?.version).toHaveLength(48);
    expect(carScreenOf({ state: 'failed', version: '' })).toEqual({ state: 'failed' });
    expect(carScreenOf({ state: 'broken' })).toBeUndefined();
    expect(carScreenOf({ state: 3 })).toBeUndefined();
  });

  it('shows step and byte progress, and frees the buttons when an install ends', () => {
    let state = working(run(started(initialState()), [{ type: 'connected' }, { type: 'target', ok: true }]));
    expect(state.busy).toBe(true);
    state = run(state, [
      { type: 'phase', index: 1, count: 5, label: 'Uploading the launcher', bytes: 1000 },
      { type: 'progress', sent: 500, total: 1000 },
    ]);
    expect(overall(state)).toEqual({ value: 0.3, text: 'Step 2 of 5: Uploading the launcher' });
    state = run(state, [{ type: 'installFinished', ok: false }]);
    expect(state.busy).toBe(false);
    expect(overall(state)).toBeUndefined();
    expect(state.result).toBe('Install failed.');
    // The car's reason stays in the log, not on the screen.
    expect(logText(state, false)).toContain('Install failed.');
  });

  it('keeps the coding read after Connect and each change, and forgets it on disconnect', () => {
    let state = run(started(initialState()), [
      { type: 'connected' }, { type: 'target', ok: true },
      { type: 'coding', known: true, coded: false, codable: true, restorable: false },
    ]);
    expect(state.coding).toEqual({ known: true, coded: false, codable: true, restorable: false, changed: false, dismissible: false });
    state = run(working(state), [
      { type: 'coding', known: true, coded: true, codable: false, restorable: true },
      { type: 'restartNeeded' },
      { type: 'toolFinished', ok: true, text: 'Coded for apps.' },
    ]);
    expect(state.coding?.coded && state.coding.restorable).toBe(true);
    // A core that says `changed` (the installer coded this head unit before) keeps it.
    state = run(state, [{ type: 'coding', known: true, coded: false, codable: false, restorable: false, changed: true }]);
    expect(state.coding).toEqual({ known: true, coded: false, codable: false, restorable: false, changed: true, dismissible: false });
    // A core with Coding checked says it can remove that note.
    state = run(state, [{ type: 'coding', known: true, coded: false, codable: false, restorable: false, changed: true, dismissible: true }]);
    expect(state.coding?.dismissible).toBe(true);
    expect(state.restart && !state.busy).toBe(true);
    state = run(state, [{ type: 'finished', text: 'Disconnected.' }]);
    expect(state.coding).toBeUndefined();
    expect(started(run(initialState(), [{ type: 'coding', known: false, coded: false, codable: false, restorable: false }])).coding)
      .toBeUndefined();
  });

  it('keeps third-party plugins detected on Connect and removal, and clears them on restart or disconnect', () => {
    const aad = {
      id: 'plugin:ro:NbtAad',
      kind: 'plugin' as const,
      name: 'NbtAad',
      location: 'ro' as const,
      paths: ['/opt/hmi/ID5/data/ro/Plugins/NbtAad', '/opt/aa'],
      connectorIds: [210],
      focusIds: [32752],
      idConflict: false,
      runtimeConflict: true,
      removable: true,
      needsRestart: true,
      needsRemount: true,
      stopAgent: false,
    };
    let state = run(started(initialState()), [
      { type: 'connected' }, { type: 'target', ok: true },
      { type: 'thirdParty', known: true, items: [aad] },
    ]);
    expect(state.thirdParty).toEqual({ known: true, items: [aad] });
    state = run(working(state), [
      { type: 'thirdParty', known: true, items: [] },
      { type: 'restartNeeded' },
      { type: 'toolFinished', ok: true, text: 'Completed.' },
    ]);
    expect(state.thirdParty).toEqual({ known: true, items: [] });
    expect(state.restart && !state.busy).toBe(true);
    state = run(state, [{ type: 'finished', text: 'Disconnected.' }]);
    expect(state.thirdParty).toBeUndefined();
    expect(started(run(initialState(), [{ type: 'thirdParty', known: true, items: [aad] }])).thirdParty)
      .toBeUndefined();
  });

  it('selects all removable third-party plugins and companions so install starts from a clean stock state', () => {
    const item = (overrides: Partial<ThirdPartyItem>): ThirdPartyItem => ({
      id: 'plugin:ro:Other',
      kind: 'plugin',
      name: 'Other',
      location: 'ro',
      paths: ['/opt/hmi/ID5/data/ro/Plugins/Other'],
      connectorIds: [299],
      focusIds: [],
      idConflict: false,
      runtimeConflict: false,
      removable: true,
      needsRestart: true,
      needsRemount: true,
      stopAgent: false,
      ...overrides,
    });
    expect(cleanupCandidates(undefined)).toEqual([]);
    expect(cleanupCandidates({ known: false, items: [item({ idConflict: true })] })).toEqual([]);

    const leftover = item({ id: 'plugin:var:Custom', name: 'Custom', location: 'var' });
    const conflicting = item({ id: 'plugin:var:Clash', name: 'Clash', location: 'var', idConflict: true });
    const aa = item({ id: 'plugin:ro:NbtAad', name: 'NbtAad', runtimeConflict: true });
    const badName = item({ id: 'plugin:ro:Bad Name', name: 'Bad Name', paths: [], idConflict: true, removable: false });

    expect(cleanupCandidates({ known: true, items: [leftover, conflicting, aa, badName] }).map(i => i.id))
      .toEqual(['plugin:var:Custom', 'plugin:var:Clash', 'plugin:ro:NbtAad']);
    expect(cleanupCandidates({ known: true, items: [leftover] }).map(i => i.id))
      .toEqual(['plugin:var:Custom']);
    expect(cleanupCandidates({ known: true, items: [badName] })).toEqual([]);

    const nbtapp = item({
      id: 'companion:nbtapp',
      kind: 'companion',
      name: 'NBTApps',
      location: 'data',
      paths: ['/var/opt/nbtapp'],
      connectorIds: [],
      runtimeConflict: true,
      needsRestart: false,
      needsRemount: false,
      stopAgent: true,
    });
    expect(cleanupCandidates({ known: true, items: [leftover, badName, nbtapp] }).map(i => i.id))
      .toEqual(['plugin:var:Custom', 'companion:nbtapp']);
  });

  it('keeps diagnostic detail out of the plain log', () => {
    const state = run(initialState(), [
      { type: 'detail', text: 'Host key ssh-rsa SHA256:abc accepted without verification.' },
      { type: 'message', text: 'QNX responded.' },
    ]);
    expect(logText(state, false)).toBe('QNX responded.');
    expect(logText(state, true, true).split('\n')[0]).toContain('QNX responded.');
    expect(logText(state, true)).toMatch(/\[ {4}0\.0s\] Host key .*\n\[ {4}1\.0s\] QNX responded\./);
  });

  it('lists fetched car logs and reports one that could not be saved', () => {
    let state = run(initialState(), [
      { type: 'log', kind: 'system', uri: 'file:///cache/slog-1.log', size: 2048 },
      { type: 'log', kind: 'collection', uri: 'file:///cache/collect-2.txt', size: 9000 },
      { type: 'log', kind: 'debug', uri: null, size: 10 },
    ]);
    expect(state.fetched).toEqual([
      { kind: 'collection', uri: 'file:///cache/collect-2.txt', size: 9000 },
      { kind: 'system', uri: 'file:///cache/slog-1.log', size: 2048 },
    ]);
    expect(logText(state, false)).toContain('Got the collected logs.');
    expect(state.result).toBe('Could not save the manager log.');
    // A kind this app does not know (a newer module) is not listed.
    const unknown = run(state, [{ type: 'log', kind: 'other' as never, uri: 'file:///x', size: 1 }]);
    expect(unknown.fetched).toEqual(state.fetched);
    expect(unknown.result).toBe('Could not save the file.');
    state = run(state, [{ type: 'toolFinished', ok: false, text: 'no manager' }]);
    expect(state.result).toBe('Failed.');
    expect(logText(state, false)).toContain('no manager');
  });

  it('offers an iDrive restart once the install has finished', () => {
    let state = working(run(started(initialState()), [{ type: 'connected' }, { type: 'target', ok: true }]));
    state = run(state, [{ type: 'restartNeeded' }, { type: 'installFinished', ok: true }]);
    expect(state).toMatchObject({ restart: true, busy: false, result: 'Installed.' });
    // Restarting is itself a tool run, which withdraws the offer.
    expect(working(state).restart).toBe(false);
    expect(run(state, [{ type: 'finished', text: 'closed' }]).restart).toBe(false);
  });

  it('ends the session on finished', () => {
    const state = run(working(started(initialState())), [
      { type: 'connected' }, { type: 'target', ok: true },
      { type: 'confirmActivation', host: 'h', hint: null },
      { type: 'finished', text: 'SSH connection closed.' },
    ]);
    expect(state).toMatchObject({ running: false, connected: false, target: false, busy: false, ask: undefined,
      result: 'Disconnected.' });
  });

  it('bounds the log', () => {
    let state = initialState();
    for (let i = 0; i < LOG_LINES + 5; i++) state = addLine(state, `line ${i}`, i);
    expect(state.log).toHaveLength(LOG_LINES);
    expect(state.log[0]?.text).toBe('line 5');
  });

  it('turns native codes into sentences, never raw errors', () => {
    expect(connectError('no-wifi')).toBe('Join the adapter’s Wi-Fi, or plug in the cable and turn on Ethernet tethering.');
    expect(connectError('no-wifi', true)).toBe('Ethernet cable has no address. Turn on Ethernet tethering.');
    expect(connectError('no-wifi', false, true)).toBe('Join the adapter’s Wi-Fi, or plug in the ENET cable through a USB Ethernet adapter.');
    expect(connectError('java.lang.IllegalStateException: x')).toBe('Could not start.');
    const iosFail = run(started(initialState()), [{ type: 'finished', text: 'Enabling SSH failed.' }]);
    expect(iosFail.result).toBe('Could not connect. Check the adapter’s Wi-Fi, or turn on Ethernet tethering if using a cable.');
    expect(reduce(started(initialState()), { type: 'finished', text: 'No link.' }, 0, true).result)
      .toBe('Could not connect. Check the adapter’s Wi-Fi or the USB Ethernet cable.');
  });

  it('names diagnostic Wi-Fi adapters when SSH was enabled but never answered', () => {
    const end = { type: 'finished', text: 'Activation reported success, but SSH did not become reachable.' } as const;
    const wifi = run(started(initialState()), [
      { type: 'detail', text: 'Interface fallback: 3 active interface(s), 0 matched, 0 usable IPv4 address(es).' },
      { type: 'detail', text: 'Selected car network: wifi.' }, end,
    ]);
    const adapter = 'This Wi-Fi adapter does not reach the head unit: diagnostic adapters '
      + 'such as MHD’s carry diagnostics only. Use the ENET cable through a USB Ethernet adapter, or a computer.';
    expect(wifi.result).toBe(adapter);
    // Known at once by the core, before SSH is enabled.
    expect(run(started(initialState()), [{ type: 'finished',
      text: 'This Wi-Fi adapter relays diagnostics only; the head unit cannot be reached through it.' }]).result)
      .toBe(adapter);
    // On the cable the same end keeps the general hint, and a new attempt forgets the Wi-Fi.
    const cable = run(started(wifi), [{ type: 'detail', text: 'Selected car network: ethernet.' }, end]);
    expect(cable.result).toBe('Could not connect. Check the adapter’s Wi-Fi, or turn on Ethernet tethering if using a cable.');
    expect(started(wifi).carWifi).toBeUndefined();
    // Other failures on Wi-Fi keep the general hint.
    const other = run(started(initialState()), [
      { type: 'detail', text: 'Selected car network: wifi.' }, { type: 'finished', text: 'Enabling SSH failed.' },
    ]);
    expect(other.result).toBe('Could not connect. Check the adapter’s Wi-Fi, or turn on Ethernet tethering if using a cable.');
  });

  it('asks to turn on Ethernet tethering when an unaddressed cable falls back to Wi-Fi and fails', () => {
    let state = run(started(initialState()), [
      { type: 'detail', text: 'Android reports 0 shared Ethernet interface(s).' },
      { type: 'detail', text: 'No managed Ethernet network was visible.' },
      { type: 'detail', text: 'Interface fallback: 6 active interface(s), 1 matched, 0 usable IPv4 address(es).' },
      { type: 'detail', text: 'Selected car network: wifi.' },
    ]);
    expect(state.cableNeedsTethering).toBe(true);
    state = run(state, [{ type: 'finished', text: 'Enabling SSH failed.' }]);
    expect(state.cableNeedsTethering).toBe(true);
    expect(state.result).toBe('Ethernet cable has no address. Turn on Ethernet tethering.');
    // Retrying clears the previous tethering hint until the new attempt inspects networks.
    expect(started(state).cableNeedsTethering).toBe(false);
  });

  it('clears the tethering hint if Wi-Fi connects, and avoids it when tethering is already reported', () => {
    const wifiConnected = run(started(initialState()), [
      { type: 'detail', text: 'Ethernet sharing status unavailable.' },
      { type: 'detail', text: 'Managed Ethernet has no IPv4 address.' },
      { type: 'detail', text: 'Selected car network: wifi.' },
      { type: 'connected' },
    ]);
    expect(wifiConnected.cableNeedsTethering).toBe(false);

    const alreadyShared = run(started(initialState()), [
      { type: 'detail', text: 'Android reports 1 shared Ethernet interface(s).' },
      { type: 'detail', text: 'Reported Ethernet sharing: 6 active interface(s), 1 matched, 0 usable IPv4 address(es).' },
    ]);
    expect(alreadyShared.cableNeedsTethering).toBe(false);
  });

  it('tracks install, update, tool, and restart outcomes for the wizard', () => {
    const ready = run(started(initialState()), [{ type: 'connected' }, { type: 'target', ok: true }]);
    const failed = run(working(ready), [{ type: 'installFinished', ok: false }]);
    expect(failed.lastOutcome).toEqual({ kind: 'install', ok: false });
    expect(failed.installedOk).toBeFalsy();

    const updated = run(working(failed), [{ type: 'updateFinished', ok: true }]);
    expect(updated.lastOutcome).toEqual({ kind: 'update', ok: true });
    expect(updated.installedOk).toBe(true);

    const toolOk = run(working(updated), [{ type: 'toolFinished', ok: true, text: 'Collected.' }]);
    expect(toolOk.lastOutcome).toEqual({ kind: 'tool', ok: true });
    expect(toolOk.restarted).toBeFalsy();

    const restarting = working(toolOk, true);
    expect(restarting.restarting).toBe(true);
    const closedOnReboot = run(restarting, [{ type: 'finished', text: 'SSH closed' }]);
    expect(closedOnReboot.restarting).toBe(false);
    expect(closedOnReboot.restarted).toBe(true);

    const restartedTool = run(working(ready, true), [{ type: 'toolFinished', ok: true, text: 'Restarted.' }]);
    expect(restartedTool.restarting).toBe(false);
    expect(restartedTool.restarted).toBe(true);
  });
});
