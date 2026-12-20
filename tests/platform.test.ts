// SPDX-License-Identifier: MPL-2.0
/** Head units: a file goes only to a car of its own unit, refused with a fixed text otherwise. */
import { describeError } from '../src/car/messages';
import { setChoice } from '../src/i18n';
import { ProtocolError } from '../src/protocol/bytes';
import { carPlatform, EVO, ORIGINAL_NBT, otherUnit, platformOf } from '../src/protocol/platform';

jest.mock('expo-file-system', () => ({ Paths: { document: 'doc' }, File: class {}, Directory: class {} }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));
jest.mock('../modules/device-key', () => ({ DeviceKey: {} }));

afterEach(() => setChoice('auto'));

const manager = (platform?: string) => ({ version: 'v', sequence: '1', formats: [4], packages: [2],
  ...(platform ? { platform } : {}) });

it('takes a car or file that names no unit for an NBT Evo', () => {
  expect([carPlatform(undefined), carPlatform({}), carPlatform({ manager: null }), carPlatform({ manager: manager() })])
    .toEqual([EVO, EVO, EVO, EVO]);
  expect(carPlatform({ manager: manager(ORIGINAL_NBT) })).toBe(ORIGINAL_NBT);
  expect([platformOf({}), platformOf({ platform: ORIGINAL_NBT })]).toEqual([EVO, ORIGINAL_NBT]);
});

it('names the unit a file is for when it is not the car\'s', () => {
  const evoCar = { manager: manager() };
  const nbtCar = { manager: manager(ORIGINAL_NBT) };
  expect(otherUnit(evoCar, [{}, { platform: EVO }])).toBeUndefined();
  expect(otherUnit(nbtCar, [{ platform: ORIGINAL_NBT }])).toBeUndefined();
  expect(otherUnit(nbtCar, [{ platform: ORIGINAL_NBT }, {}])).toBe('for-evo');
  expect(otherUnit(evoCar, [{}, { platform: ORIGINAL_NBT }])).toBe('for-original-nbt');
  // A unit this phone does not know: every file is another unit's.
  expect(otherUnit({ manager: manager('qnx8-aarch64le') }, [{ platform: ORIGINAL_NBT }])).toBe('for-original-nbt');
  expect(otherUnit(nbtCar, [])).toBeUndefined();
});

it('says why in each language', () => {
  for (const language of ['en', 'fr', 'de', 'it', 'es', 'zh', 'ja'] as const) {
    setChoice(language);
    const texts = ['for-evo', 'for-original-nbt'].map(code => describeError(new ProtocolError(code)));
    expect(new Set([...texts, describeError(new ProtocolError('bad-reply'))]).size).toBe(3);
  }
  setChoice('en');
  expect(describeError(new ProtocolError('for-evo'))).toBe("This file is for NBT Evo head units, not this car's.");
});
