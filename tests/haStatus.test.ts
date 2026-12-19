// SPDX-License-Identifier: MPL-2.0
/** What More › Home Assistant says of the forward: when a value last went, the last failure and
 * when, whether it waits, and how often it reads and sends, in each language. */
import { haClock, haInterval, haStatusLines } from '../src/car/haStatus';
import { setChoice } from '../src/i18n';

jest.mock('expo-file-system', () => ({ Paths: { document: 'doc' }, File: class {}, Directory: class {} }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));
jest.mock('../modules/device-key', () => ({ DeviceKey: {} }));

const NOW = new Date(2026, 11, 19, 10, 0, 0).getTime();
const SENT = new Date(2026, 11, 19, 9, 58, 7).getTime();
const FAILED = new Date(2026, 11, 19, 9, 41, 30).getTime();

afterEach(() => setChoice('auto'));

it('says when a value last went, the last failure and when, and the wait after it', () => {
  setChoice('en');
  expect(haStatusLines({ sent: 0 }, NOW)).toEqual(['Reading the car’s values.', 'Nothing sent since the app opened.']);
  expect(haStatusLines({ waiting: 'off', sent: 0 }, NOW)).toEqual(['Off: nothing is sent.']);
  const lines = haStatusLines({ sent: 12, lastSentAt: SENT, lastError: { code: 'unauthorized', status: 401, at: FAILED } }, NOW);
  expect(lines).toEqual([
    'Reading the car’s values.',
    `Last sent at ${haClock(SENT, NOW)} (12 values since the app opened).`,
    `Last error, at ${haClock(FAILED, NOW)}: Home Assistant refused the token.`,
  ]);
  expect(haClock(SENT, NOW)).toMatch(/58:07/);
  expect(haStatusLines({ sent: 0, error: 'network', lastError: { code: 'network', at: FAILED } }, NOW).at(-1))
    .toBe('Trying again in a minute.');
  // Another day: the date too.
  expect(haClock(SENT - 86_400_000, NOW)).toMatch(/2026/);
  expect(haInterval()).toBe('The car is read every 5 s. A value is sent when it changes, and every 5 minutes anyway.');
});

it('says every status line in each language', () => {
  for (const language of ['en', 'fr', 'de', 'it', 'es', 'zh', 'ja'] as const) {
    setChoice(language);
    const texts = [
      ...haStatusLines({ sent: 1, lastSentAt: SENT, error: 'status', errorStatus: 502,
        lastError: { code: 'status', status: 502, at: FAILED } }, NOW),
      ...haStatusLines({ sent: 3, lastSentAt: SENT }, NOW),
      ...haStatusLines({ sent: 0 }, NOW),
      haInterval(),
    ];
    expect(texts.join('\n')).not.toMatch(/\{|undefined|NaN/);
    expect(texts.join('\n')).toMatch(/502/);
  }
});
