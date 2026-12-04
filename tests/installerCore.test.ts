// SPDX-License-Identifier: MPL-2.0
import { chooseCore, parseInstallerCores, type InstallerCore } from '../src/installer/core/catalog';
const core: InstallerCore = { version: '0.6.1', sequence: 6001, host: 1, prerelease: false,
  url: 'https://github.com/NBTFoundry/installer/releases/download/v0.6.1/nbt-installer-core-0.6.1.nbtc',
  size: 13000, sha256: 'a'.repeat(64) };
test('installer core catalog accepts only bounded release assets with consistent versions', () => {
  expect(parseInstallerCores([core])).toEqual([core]);
  for (const change of [{ url: 'https://example.com/core' }, { size: 3 * 1024 * 1024 },
    { sequence: 6002 }, { sha256: 'a' }, { host: 0 }, { prerelease: 'false' }, { version: '01.6.1' }]) {
    expect(parseInstallerCores([{ ...core, ...change }])).toEqual([]);
  }
  expect(parseInstallerCores(Array(65).fill(core))).toEqual([]);
});
test('core choice respects beta preference, native compatibility and rollback floor', () => {
  const beta = { ...core, version: '0.6.2', sequence: 6002, prerelease: true };
  const otherHost = { ...core, version: '0.7.0', sequence: 7000, host: 2 };
  expect(chooseCore([core, beta, otherHost], false, 1, 0)).toBe(core);
  expect(chooseCore([core, beta, otherHost], true, 1, 0)).toBe(beta);
  expect(chooseCore([beta], false, 1, 0)).toBe(beta);
  expect(chooseCore([beta], false, 1, 6003)).toBeUndefined();
  expect(chooseCore([core, beta], false, 1, 6002)).toBeUndefined();
  expect(chooseCore([core, beta], true, 1, 6003)).toBeUndefined();
});
