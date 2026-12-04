// SPDX-License-Identifier: MPL-2.0
import {
  answerActivation, bundled, chosenRelease, connect, defaults, disconnect, install, runTool, update,
} from '../src/installer/session';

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
    expect(() => disconnect()).not.toThrow();
  });
});
