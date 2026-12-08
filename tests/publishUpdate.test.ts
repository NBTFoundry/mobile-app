// SPDX-License-Identifier: MPL-2.0
/** `yarn ota`: which store builds an update goes to, and which changes it carries. */
import { PLATFORMS, bundled, hasPlatform, isNative, isNativeFor, leadingJson, ledgerBuilds, newestBuilds, parseOptions, parsePlatforms, versionBelow } from '../scripts/publishUpdate';

const build = (code: number, version: string, runtime: string, created: string) => ({
  appBuildVersion: String(code),
  appVersion: version,
  runtimeVersion: runtime,
  gitCommitHash: `c${code}`,
  createdAt: created,
});

it('takes the newest build of each of the two newest runtimes', () => {
  const list = [
    build(1013, '0.4.0', '0.4.0-aaa', '2026-11-29T09:48'),
    build(1016, '0.6.0', '0.6.0-ccc', '2026-12-02T10:54'),
    build(1014, '0.4.0', '0.4.0-bbb', '2026-11-29T11:01'),
    build(1015, '0.5.0', '0.5.0-bbb', '2026-12-01T23:09'),
    build(1017, '0.6.0', '0.6.0-ccc', '2026-12-03T08:00'),
  ];
  expect(newestBuilds(list, 2).map(b => b.code)).toEqual(['1017', '1015']);
  expect(newestBuilds(list, 1).map(b => b.runtime)).toEqual(['0.6.0-ccc']);
  expect(newestBuilds([{ appVersion: '0.1.0' }], 2)).toEqual([]);
});

it('counts a module’s native side as native, its TypeScript as JavaScript', () => {
  expect(isNative('modules/car-install/android/src/main/java/Module.kt')).toBe(true);
  expect(isNative('modules/car-install/expo-module.config.json')).toBe(true);
  expect(isNative('modules/car-install/index.ts')).toBe(false);
  expect(isNative('app.config.ts')).toBe(true);
  expect(isNative('eas/pins.env')).toBe(true);
  expect(isNative('src/App.tsx')).toBe(false);
  expect(isNativeFor('modules/car-link/ios/Module.swift', 'ios')).toBe(true);
  expect(isNativeFor('modules/car-link/ios/Module.swift', 'android')).toBe(false);
  expect(isNativeFor('modules/car-link/android/Module.kt', 'android')).toBe(true);
  expect(isNativeFor('modules/car-link/android/Module.kt', 'ios')).toBe(false);
  expect(isNativeFor('modules/car-install/expo-module.config.json', 'ios')).toBe(true);
  expect(isNativeFor('modules/car-install/expo-module.config.json', 'android')).toBe(true);
  expect(isNativeFor('app.config.ts', 'ios')).toBe(true);
  expect(isNativeFor('app.config.ts', 'android')).toBe(true);
  expect(isNativeFor('modules/car-install/index.ts', 'ios')).toBe(false);
  expect(isNativeFor('modules/car-install/index.ts', 'android')).toBe(false);
});

it('sends what reaches the bundle, not docs, tests, scripts or the native side', () => {
  expect(bundled(['docs/updates.md', 'tests/a.test.ts', 'scripts/publishUpdate.js', 'package.json',
    'yarn.lock', 'eas.json', 'plugins/withCarApp.js', 'modules/car-link/android/x.kt', 'README.md',
    'android-play-upload-cert.sha256', 'release/notes/0.9.1.md'])).toEqual([]);
  expect(bundled(['src/installer/CodingPanel.tsx', 'modules/car-install/index.ts', 'legal/notices.json', 'index.ts']))
    .toEqual(['src/installer/CodingPanel.tsx', 'modules/car-install/index.ts', 'legal/notices.json', 'index.ts']);
});

it('reads the JSON eas-cli prints, before any text after it', () => {
  expect(leadingJson('[{"a":"x]}"}]\nA newer eas-cli is out {')).toEqual([{ a: 'x]}' }]);
  expect(leadingJson('note\n{"b":[1,{"c":"\\"}"}]}')).toEqual({ b: [1, { c: '"}' }] });
  expect(() => leadingJson('nothing')).toThrow();
});

it('compares app versions part by part', () => {
  expect(versionBelow('0.4.0', '0.5.0')).toBe(true);
  expect(versionBelow('0.5.0', '0.5.0')).toBe(false);
  expect(versionBelow('0.10.0', '0.9.1')).toBe(false);
});

it('parses target platforms and matches update platform lists', () => {
  expect(parsePlatforms(['hello'])).toEqual([...PLATFORMS]);
  expect(parsePlatforms(['hello', '--platform', 'all'])).toEqual([...PLATFORMS]);
  expect(parsePlatforms(['hello', '--platform', 'ios'])).toEqual(['ios']);
  expect(parsePlatforms(['hello', '--platform=android', '--dry-run'])).toEqual(['android']);
  expect(() => parsePlatforms(['hello', '--platform', 'web'])).toThrow();
  expect(() => parsePlatforms(['hello', '--platform'])).toThrow();
  expect(hasPlatform({ platforms: 'android' }, 'android')).toBe(true);
  expect(hasPlatform({ platforms: 'android' }, 'ios')).toBe(false);
  expect(hasPlatform({ platforms: 'android, ios' }, 'ios')).toBe(true);
  expect(hasPlatform({}, 'ios')).toBe(true);
});

it('reads schema-1 GitHub ledger builds by platform and channel and parses CLI options', () => {
  const ledger = {
    schema: 1,
    builds: [
      { platform: 'android', channel: 'production', version: '0.9.0', build: 1028, runtime: '0.9.0-aaa', commit: 'a'.repeat(40), created: '2026-12-05T10:00:00Z' },
      { platform: 'android', channel: 'production', version: '0.9.1', build: 9001, runtime: '0.9.1-bbb', commit: 'b'.repeat(40), created: '2026-12-08T10:00:00Z' },
      { platform: 'android', channel: 'preview', version: '0.9.1', build: 9002, runtime: '0.9.1-bbb', commit: 'c'.repeat(40), created: '2026-12-08T11:00:00Z' },
      { platform: 'ios', channel: 'production', version: '0.9.1', build: 9001, runtime: '0.9.1-ccc', commit: 'b'.repeat(40), created: '2026-12-08T10:05:00Z' },
    ],
  };
  expect(newestBuilds(ledgerBuilds(ledger, 'android', 'production'), 2).map(b => b.code)).toEqual(['9001', '1028']);
  expect(newestBuilds(ledgerBuilds(ledger, 'ios', 'production'), 2).map(b => b.code)).toEqual(['9001']);
  expect(() => ledgerBuilds({ schema: 2, builds: [] }, 'android', 'production')).toThrow();
  expect(() => ledgerBuilds(null, 'android', 'production')).toThrow();

  expect(parseOptions(['msg', 'production', '--builds-file', '/tmp/b.json', '--source=github', '--dry-run'])).toEqual({
    dryRun: true,
    buildsFile: '/tmp/b.json',
    source: 'github',
    platforms: [...PLATFORMS],
    positional: ['msg', 'production'],
  });
  expect(() => parseOptions(['msg', '--source=other'])).toThrow();
  expect(() => parseOptions(['msg', '--builds-file'])).toThrow();
});
