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
