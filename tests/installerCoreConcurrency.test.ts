// SPDX-License-Identifier: MPL-2.0
import { actionsFacade, activateActions } from '../modules/car-install/actions';
import type { ActionHost } from '../modules/car-install/host';
let mockResolve: (value: unknown) => void = () => {};
const mockNative = {
  corePackage: jest.fn(() => new Promise(resolve => { mockResolve = resolve; })),
  connect: jest.fn().mockResolvedValue({ addresses: [], mobileData: false, cable: false }),
  addListener: jest.fn(() => ({ remove() {} })),
};
jest.mock('../modules/car-install', () => ({ CarInstallHost: mockNative, downloadableInstaller: true }));
jest.mock('expo-file-system', () => ({ File: class {}, Paths: {} }));
test('cache verification and connection cannot overlap', async () => {
  const facade = actionsFacade(mockNative as unknown as ActionHost);
  activateActions({ host: 1, create: () => ({ connected: async () => {}, install: async () => {},
    update: async () => {}, tool: async () => {} }) });
  const { prepareInstallerCore } = await import('../src/installer/core/loader');
  const preparing = prepareInstallerCore([], false);
  const settings = { host: '192.168.1.119', port: 22, user: 'root', password: 'fixture', gateway: null };
  await expect(facade.connect(settings)).rejects.toThrow('busy');
  expect(mockNative.connect).not.toHaveBeenCalled();
  mockResolve({ source: 'return {host:1,create(){return {connected(){},install(){},update(){},tool(){}}}}',
    version: '0.6.1', sequence: 6001, host: 1, sha256: 'a'.repeat(64) });
  await preparing;
  await expect(facade.connect(settings)).resolves.toEqual({ addresses: [], mobileData: false, cable: false });
});
