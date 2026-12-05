// SPDX-License-Identifier: MPL-2.0
import { parseArtwork, validIcon } from '../src/store/appIcons';
import { readFileSync } from 'node:fs';
import { extractPackageIcon, iconWindow } from '../src/protocol/packageIcon';
import { fromHex } from '../src/protocol/bytes';
jest.mock('expo-file-system', () => ({ Directory: jest.fn(() => ({ exists: true })), File: jest.fn(() => ({ write: jest.fn(), uri: 'file:///cache/icon.png' })), Paths: { cache: '' } }));
test('catalog artwork is bound to the digest and trusted site path', () => {
  const hash = 'a'.repeat(64);
  expect(parseArtwork(`icons/test-${hash}.png`, hash)?.uri).toBe(`https://nbtfoundry.github.io/icons/test-${hash}.png`);
  for (const path of [`https://evil.test/${hash}.png`, `icons/../${hash}.png`, `icons/test-${'b'.repeat(64)}.png`]) {
    expect(parseArtwork(path, hash)).toBeUndefined();
  }
});
test('PNG decoder rejects unbounded dimensions and compressed metadata', () => {
  expect(validIcon(new Uint8Array(1024))).toBe(false);
  expect(validIcon(fromHex('89504e470d0a1a0a0000000d49484452'))).toBe(false);
});
test('check zstd windows before the streaming decoder allocates history', () => {
  const frame = new Uint8Array(18);
  frame.set([0x28, 0xb5, 0x2f, 0xfd, 0, 104]); // 8 MiB
  expect(iconWindow(frame)).toBe(true);
  frame[5] = 105;
  expect(iconWindow(frame)).toBe(false);
  frame[4] = 0x20; frame[5] = 100;
  expect(iconWindow(frame)).toBe(true);
  frame[4] = 0x28;
  expect(iconWindow(frame)).toBe(false);
});

test('a local .nbt supplies its own icon and friendly name without extracting other files', async () => {
  const bytes = new Uint8Array(readFileSync(`${__dirname}/fixtures/presentation.nbt`));
  const result = await extractPackageIcon(bytes.subarray(0, 4096), bytes.length, 'a'.repeat(64),
    async (offset, length) => bytes.slice(offset, offset + length));
  expect(result).toEqual({ icon: 'file:///cache/icon.png', name: 'My application' });
});
