// SPDX-License-Identifier: MPL-2.0
import {
  answerActivation, bundled, chosenRelease, connect, defaults, disconnect, install, runTool, update,
} from '../src/installer/session';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-file-system', () => ({ File: class {}, Directory: class {}, Paths: {} }));
jest.mock('expo-keep-awake', () => ({ activateKeepAwakeAsync: jest.fn(), deactivateKeepAwake: jest.fn() }));
jest.mock('../modules/car-install', () => ({ installerAvailable: false, CarInstall: null }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));
jest.mock('../src/car/operations', () => ({ releaseCarNetwork: jest.fn() }));
jest.mock('../src/store/library', () => ({ newestFor: jest.fn(() => undefined), packageFile: jest.fn() }));

describe('installer session when the native module is absent', () => {
  it('returns safe empty values and treats actions as no-ops without throwing', async () => {
    expect(bundled()).toEqual({
      available: false, version: '', sequence: 0, message: '', testApp: false,
      controllerExample: '', files: false, installerVersion: '',
    });
    expect(chosenRelease([])).toEqual({ available: false, version: '', sequence: 0, file: null });
    expect(defaults()).toEqual({ host: '', port: 0, user: '', password: '' });
    await expect(connect({ host: '169.254.199.119', port: 22, user: 'root', password: '', gateway: null }))
      .resolves.toBeUndefined();
    expect(() => answerActivation(false)).not.toThrow();
    expect(() => install(null)).not.toThrow();
    expect(() => update(null)).not.toThrow();
    expect(() => runTool('logOn')).not.toThrow();
    expect(() => runTool('removeThirdParty', 'plugin:ro:NbtAad')).not.toThrow();
    expect(() => disconnect()).not.toThrow();
  });

  it('forwards removeThirdParty tool requests with the selected item id when native module is present', async () => {
    jest.resetModules();
    const toolMock = jest.fn(() => true);
    const connectMock = jest.fn(async () => ({ addresses: [], mobileData: false, cable: false }));
    jest.doMock('../modules/car-install', () => ({
      installerAvailable: true,
      CarInstall: {
        addListener: jest.fn(() => ({ remove: jest.fn() })),
        bundled: jest.fn(() => ({ available: false, version: '', sequence: 0, message: '', testApp: false, controllerExample: '', files: false, installerVersion: '' })),
        release: jest.fn(),
        defaults: jest.fn(() => ({ host: '169.254.199.119', port: 22, user: 'root', password: '' })),
        connect: connectMock,
        confirmActivation: jest.fn(),
        install: jest.fn(() => true),
        update: jest.fn(() => true),
        tool: toolMock,
        disconnect: jest.fn(),
      },
    }));
    const { runTool: isolatedRunTool } = await import('../src/installer/session');
    isolatedRunTool('removeThirdParty', 'plugin:ro:NbtAad');
    expect(toolMock).toHaveBeenCalledWith('removeThirdParty', 'plugin:ro:NbtAad');
    // Coding checked (CodingPanel) goes to the core the same way.
    const { CODING_CHECKED } = await import('../src/installer/coding');
    isolatedRunTool(CODING_CHECKED);
    expect(toolMock).toHaveBeenCalledWith('codingChecked', null);
    // The display test's picture and answer (DisplayPanel).
    isolatedRunTool('displayPicture');
    expect(toolMock).toHaveBeenCalledWith('displayPicture', null);
    isolatedRunTool('displaySeen', 'red');
    expect(toolMock).toHaveBeenCalledWith('displaySeen', 'red');
    // The car screen switch (CarScreen).
    isolatedRunTool('screenRetry');
    expect(toolMock).toHaveBeenCalledWith('screenRetry', null);
    jest.dontMock('../modules/car-install');
  });

  it('drops the display test picture question on Not now', async () => {
    jest.resetModules();
    let onEvent: (e: unknown) => void = () => {};
    jest.doMock('react', () => ({ useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get() }));
    jest.doMock('../modules/car-install', () => ({
      installerAvailable: true,
      CarInstall: {
        addListener: jest.fn((_ev: string, cb: (e: unknown) => void) => { onEvent = cb; return { remove: jest.fn() }; }),
        defaults: jest.fn(() => ({ host: '169.254.199.119', port: 22, user: 'root', password: '' })),
        connect: jest.fn(async () => ({ addresses: [], mobileData: false, cable: false })),
        tool: jest.fn(() => true),
        disconnect: jest.fn(),
      },
    }));
    const session = await import('../src/installer/session');
    await session.connect({ host: '169.254.199.119', port: 22, user: 'root', password: '', gateway: null });
    onEvent({ type: 'connected' });
    onEvent({ type: 'target', ok: true, platform: 'qnx6.5-x86' });
    onEvent({ type: 'display', next: 'picture' });
    expect(session.useInstaller().display).toBe('picture');
    session.dismissDisplay();
    expect(session.useInstaller().display).toBeUndefined();
    expect(session.useInstaller().platform).toBe('qnx6.5-x86');
    jest.dontMock('react');
    jest.dontMock('../modules/car-install');
  });

  it('chains cleanAndInstall on toolFinished(ok) after a tick, and aborts on failure or disconnect', async () => {
    const setup = async (toolOk = true) => {
      jest.resetModules();
      let onEvent: (e: unknown) => void = () => {};
      const toolMock = jest.fn(() => toolOk);
      const installMock = jest.fn(() => true);
      jest.doMock('../modules/car-install', () => ({
        installerAvailable: true,
        CarInstall: {
          addListener: jest.fn((_ev: string, cb: (e: unknown) => void) => { onEvent = cb; return { remove: jest.fn() }; }),
          bundled: jest.fn(() => ({ available: false, version: '', sequence: 0, message: '', testApp: false, controllerExample: '', files: false, installerVersion: '' })),
          release: jest.fn(),
          defaults: jest.fn(() => ({ host: '169.254.199.119', port: 22, user: 'root', password: '' })),
          connect: jest.fn(async () => ({ addresses: ['169.254.199.1'], mobileData: true, cable: false })),
          confirmActivation: jest.fn(),
          install: installMock,
          update: jest.fn(() => true),
          tool: toolMock,
          disconnect: jest.fn(),
        },
      }));
      const session = await import('../src/installer/session');
      await session.connect({ host: '169.254.199.119', port: 22, user: 'root', password: '', gateway: null });
      onEvent({ type: 'connected' });
      onEvent({ type: 'target', ok: true });
      return { session, onEvent, toolMock, installMock };
    };

    // 1. Happy path: cleanup succeeds -> install starts on next tick.
    {
      const { session, onEvent, toolMock, installMock } = await setup();
      session.cleanAndInstall(['plugin:ro:NbtAad', 'companion:nbtapp'], 'file://pkg.nbtr');
      expect(toolMock).toHaveBeenCalledWith('cleanThirdParty', 'plugin:ro:NbtAad\ncompanion:nbtapp');
      onEvent({ type: 'restartNeeded' });
      onEvent({ type: 'toolFinished', ok: true, text: 'Completed.' });
      expect(installMock).not.toHaveBeenCalled();
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(installMock).toHaveBeenCalledWith('file://pkg.nbtr');
      onEvent({ type: 'finished', text: 'Done.' });
    }

    // 2. Failure path: cleanup fails -> install never starts.
    {
      const { session, onEvent, installMock } = await setup();
      session.cleanAndInstall(['companion:nbtapp'], 'file://pkg.nbtr');
      onEvent({ type: 'toolFinished', ok: false, text: 'Failed.' });
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(installMock).not.toHaveBeenCalled();
      onEvent({ type: 'finished', text: 'Done.' });
    }

    // 3. Disconnect before deferred tick: install never starts.
    {
      const { session, onEvent, installMock } = await setup();
      session.cleanAndInstall(['companion:nbtapp'], 'file://pkg.nbtr');
      onEvent({ type: 'toolFinished', ok: true, text: 'Completed.' });
      onEvent({ type: 'finished', text: 'Disconnected.' });
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(installMock).not.toHaveBeenCalled();
    }

    // 4. Synchronous tool start refusal: does not arm pending install.
    {
      const { session, onEvent, installMock } = await setup(false);
      session.cleanAndInstall(['companion:nbtapp'], 'file://pkg.nbtr');
      onEvent({ type: 'toolFinished', ok: true, text: 'Unrelated tool.' });
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(installMock).not.toHaveBeenCalled();
    }

    jest.dontMock('../modules/car-install');
  });
});

describe('which head units the loaded installer program installs on', () => {
  const load = (platforms?: () => string[] | undefined) => {
    jest.resetModules();
    jest.doMock('../modules/car-install', () => ({ installerAvailable: true, CarInstall: { ...(platforms ? { platforms } : {}) } }));
    return (jest.requireActual('../src/installer/session') as typeof import('../src/installer/session')).installerTakes;
  };
  it('takes NBT Evo always, the original NBT only from a program that names it', () => {
    const named = load(() => ['qnx6.5-armv7le', 'qnx6.5-x86']);
    expect([undefined, 'qnx6.5-armv7le', 'qnx6.5-x86', 'qnx8-aarch64le'].map(named)).toEqual([true, true, true, false]);
    // A program before the original NBT's, and a build without downloaded programs: NBT Evo only.
    for (const older of [load(() => undefined), load()]) {
      expect([undefined, 'qnx6.5-armv7le', 'qnx6.5-x86'].map(older)).toEqual([true, true, false]);
    }
  });
});
