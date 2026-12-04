// SPDX-License-Identifier: MPL-2.0
const mockPackage = jest.fn();
const mockAccept = jest.fn();
const mockActivate = jest.fn();
const mockDownload = jest.fn();
let mockSize = 1000;
jest.mock('../modules/car-install', () => ({
  downloadableInstaller: true,
  CarInstallHost: { corePackage: mockPackage, acceptCore: mockAccept },
}));
jest.mock('../modules/car-install/actions', () => ({ activateActions: mockActivate, beginInstallerPreparation: () => () => {} }));
jest.mock('expo-file-system', () => ({
  Paths: { document: 'file://app/' },
  File: class {
    uri = 'file://app/installer-core.part'; exists = true; size = mockSize;
    static downloadFileAsync = mockDownload;
    delete() { this.exists = false; }
  },
}));
const checked = { source: 'return {host:1,create(){return {connected(){},install(){},update(){},tool(){}}}}',
  version: '0.6.1', sequence: 6001, host: 1, sha256: 'a'.repeat(64) };
const entry = { version: '0.6.1', sequence: 6001, host: 1, prerelease: false,
  url: 'https://github.com/NBTFoundry/installer/releases/download/v0.6.1/nbt-installer-core-0.6.1.nbtc', size: 1000, sha256: 'a'.repeat(64) };
async function loader() { return import('../src/installer/core/loader'); }
beforeEach(() => {
  jest.resetModules(); jest.clearAllMocks(); mockSize = 1000;
  mockAccept.mockResolvedValue(undefined); mockDownload.mockResolvedValue(undefined);
});
test('loads the verified cache offline without downloading', async () => {
  mockPackage.mockResolvedValue(checked);
  await (await loader()).prepareInstallerCore([], false);
  expect(mockDownload).not.toHaveBeenCalled();
  expect(mockActivate).toHaveBeenCalledTimes(1);
});
test('only promotes a new package after native verification and evaluation', async () => {
  mockPackage.mockImplementation((uri: string | null) => uri ? Promise.resolve(checked) : Promise.reject(new Error('missing')));
  await (await loader()).prepareInstallerCore([entry], false);
  expect(mockAccept).toHaveBeenCalledWith('file://app/installer-core.part', checked.sha256);
  expect(mockActivate).toHaveBeenCalledTimes(1);
  expect(mockPackage.mock.invocationCallOrder[1]).toBeLessThan(mockAccept.mock.invocationCallOrder[0]!);
});
test('a rejected signature never reaches activation or acceptance', async () => {
  mockPackage.mockRejectedValue(new Error('core'));
  await (await loader()).prepareInstallerCore([entry], false);
  expect(mockActivate).not.toHaveBeenCalled(); expect(mockAccept).not.toHaveBeenCalled();
});
test('failed evaluation does not change the rollback floor', async () => {
  mockPackage.mockImplementation((uri: string | null) => uri
    ? Promise.resolve({ ...checked, source: 'throw new Error("bad core")' }) : Promise.reject(new Error('missing')));
  await (await loader()).prepareInstallerCore([entry], false);
  expect(mockActivate).not.toHaveBeenCalled(); expect(mockAccept).not.toHaveBeenCalled();
});
test('a failed update keeps the accepted core usable', async () => {
  mockPackage.mockImplementation((uri: string | null) => uri ? Promise.reject(new Error('core')) : Promise.resolve(checked));
  const newer = { ...entry, version: '0.6.2', sequence: 6002 };
  await (await loader()).prepareInstallerCore([newer], false);
  expect(mockActivate).toHaveBeenCalledTimes(1); expect(mockAccept).not.toHaveBeenCalled();
});
