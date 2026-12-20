// SPDX-License-Identifier: MPL-2.0
import { actionsFacade, activateActions } from '../modules/car-install/actions';
import type { ActionHost, ProgramHost } from '../modules/car-install/host';
import type { InstallerEvent } from '../modules/car-install';
test('disconnect invalidates old action host calls before another session starts', async () => {
  let listener: (event: InstallerEvent) => void = () => {};
  const execute = jest.fn().mockResolvedValue({ stdout: '', stderr: '', exit: 0, signal: null, truncated: false });
  const native = { addListener: (_: string, callback: typeof listener) => { listener = callback; return { remove() {} }; },
    releasePrepared: jest.fn(),
    connect: jest.fn().mockResolvedValue({ addresses: [], mobileData: false, cable: false }), execute } as unknown as ActionHost;
  let first: ProgramHost | undefined;
  const facade = actionsFacade(native);
  activateActions({ host: 1, create(host) {
    first ??= host;
    return { connected: async () => {}, install: async () => {}, update: async () => {}, tool: async () => {} };
  } });
  const settings = { host: '192.168.1.119', port: 22, user: 'root', password: 'fixture', gateway: null };
  await facade.connect(settings);
  await first!.execute('echo OK', '', '', 64, 5);
  listener({ type: 'finished', text: 'Disconnected.' });
  await facade.connect(settings);
  expect(() => first!.execute('echo STALE', '', '', 64, 5)).toThrow('closed');
  expect(execute).toHaveBeenCalledTimes(1);
  first!.releasePrepared(42);
  expect(native.releasePrepared).toHaveBeenCalledWith(42);
});

test('actionsFacade exposes thirdPartyEvents and allows deferred install after cleanThirdParty finishes', async () => {
  let nativeListener: (event: InstallerEvent) => void = () => {};
  const native = {
    addListener: (_: string, callback: typeof nativeListener) => { nativeListener = callback; return { remove() {} }; },
    releasePrepared: jest.fn(),
    connect: jest.fn().mockResolvedValue({ addresses: [], mobileData: false, cable: false }),
    execute: jest.fn(),
  } as unknown as ActionHost;

  let seenThirdPartyEvents: boolean | undefined;
  let emitFromProgram: (event: InstallerEvent) => void = () => {};
  const installCalls: (string | null)[] = [];
  const facade = actionsFacade(native);

  activateActions({
    host: 1,
    create(host, emit) {
      seenThirdPartyEvents = host.thirdPartyEvents;
      emitFromProgram = emit;
      return {
        connected: async () => {},
        install: async uri => {
          installCalls.push(uri);
          emit({ type: 'installFinished', ok: true });
        },
        update: async () => {},
        tool: async () => {
          emit({ type: 'toolFinished', ok: true, text: 'Completed.' });
        },
      };
    },
  });

  const settings = { host: '192.168.1.119', port: 22, user: 'root', password: 'fixture', gateway: null };
  await facade.connect(settings);
  expect(seenThirdPartyEvents).toBe(true);

  nativeListener({ type: 'connected' });
  nativeListener({ type: 'target', ok: true });
  await new Promise(resolve => setTimeout(resolve, 0));

  let chainedResult: boolean | undefined;
  let installDone = false;
  facade.addListener('onEvent', event => {
    if (event.type === 'toolFinished' && event.ok) {
      // Directly inside emit() before .finally() runs, busy is still true; deferring via setTimeout succeeds.
      setTimeout(() => { chainedResult = facade.install('file://release.nbtr'); }, 0);
    }
    if (event.type === 'installFinished') installDone = true;
  });

  expect(facade.tool('cleanThirdParty', 'companion:nbtapp')).toBe(true);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(chainedResult).toBe(true);
  expect(installDone).toBe(true);
  expect(installCalls).toEqual(['file://release.nbtr']);
  expect(typeof emitFromProgram).toBe('function');
});

test('the target event\'s head unit goes to connected(), and the program says which units it takes', async () => {
  let listener: (event: InstallerEvent) => void = () => {};
  const native = { addListener: (_: string, callback: typeof listener) => { listener = callback; return { remove() {} }; },
    connect: jest.fn().mockResolvedValue({ addresses: [], mobileData: false, cable: false }) } as unknown as ActionHost;
  const facade = actionsFacade(native);
  const seen: (string | undefined)[] = [];
  const create = () => ({ connected: async (platform?: string) => { seen.push(platform); },
    install: async () => {}, update: async () => {}, tool: async () => {} });
  activateActions({ host: 1, create });
  expect(facade.platforms?.()).toBeUndefined();
  const settings = { host: '192.168.1.119', port: 22, user: 'root', password: 'fixture', gateway: null };
  await facade.connect(settings);
  listener({ type: 'target', ok: true, platform: 'qnx6.5-x86' });
  await new Promise(resolve => setTimeout(resolve, 0));
  listener({ type: 'finished', text: 'Disconnected.' });
  activateActions({ host: 1, platforms: ['qnx6.5-armv7le', 'qnx6.5-x86', 7 as unknown as string], create });
  expect(facade.platforms?.()).toEqual(['qnx6.5-armv7le', 'qnx6.5-x86']);
  await facade.connect(settings);
  // The native module sends null when the core did not read the unit: NBT Evo, as before.
  listener({ type: 'target', ok: true, platform: null as unknown as string });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(seen).toEqual(['qnx6.5-x86', undefined]);
});
