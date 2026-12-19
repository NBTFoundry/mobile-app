// SPDX-License-Identifier: MPL-2.0
/** Home Assistant's failures as fixed texts, in the language shown; never the server's own. */
import { describeError } from '../src/car/messages';
import { setChoice } from '../src/i18n';
import { HaError, type HaErrorCode } from '../src/protocol/homeAssistant';

jest.mock('expo-file-system', () => ({ Paths: { document: 'doc' }, File: class {}, Directory: class {} }));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));
jest.mock('../modules/device-key', () => ({ DeviceKey: {} }));

afterEach(() => setChoice('auto'));

it('says every Home Assistant failure in each language', () => {
  const codes: HaErrorCode[] = ['bad-url', 'not-https', 'credentials', 'local', 'bad-token', 'unauthorized', 'not-found',
    'network', 'timeout', 'status', 'reply'];
  for (const language of ['en', 'fr', 'de', 'it', 'es', 'zh', 'ja'] as const) {
    setChoice(language);
    const texts = codes.map(code => describeError(new HaError(code, code === 'status' ? 502 : undefined)));
    expect(new Set(texts).size).toBe(codes.length);
    expect(texts.join('\n')).not.toMatch(/\{|undefined/);
  }
  setChoice('en');
  expect(describeError(new HaError('status', 502))).toBe('Home Assistant answered with error 502.');
  setChoice('fr');
  expect(describeError(new HaError('unauthorized', 401))).toBe('Home Assistant a refusé le jeton.');
});
