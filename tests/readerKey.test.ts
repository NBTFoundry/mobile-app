// SPDX-License-Identifier: MPL-2.0
/** The reader key's route and what the phone stores of it. */
import { registerReader } from '../src/protocol/actions';
import { CarError, CarSession, type LinkRequest, type LinkResponse } from '../src/protocol/session';
import { methodFor, readerBody } from '../src/protocol/signing';
import { loadReaders, saveReaders } from '../src/store/haReader';
import { SoftwareKey } from './support/softwareKey';

const mockStorage = new Map<string, string>();
jest.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => mockStorage.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { mockStorage.set(key, value); },
  deleteItemAsync: async (key: string) => { mockStorage.delete(key); },
}));
jest.mock('../modules/car-link', () => ({ CarLink: {} }));

const key = new SoftwareKey();
const answering = (status: number, body: string) => {
  const sent: LinkRequest[] = [];
  const request = async (r: LinkRequest): Promise<LinkResponse> => {
    if (r.route === '/v1/nonce') return { status: 200, body: 'NBT-REQ-1\n', nonce: 'ab'.repeat(32) };
    sent.push(r);
    return { status, body };
  };
  return { session: new CarSession({ request }, key, '172.16.222.1:8080'), sent };
};

it('sends the exact body, and an empty key to remove it', async () => {
  expect(methodFor('/v1/reader')).toBe('POST');
  const { session, sent } = answering(200, 'OK\n');
  expect(await registerReader(session, 'ha-bridge', key.publicKey)).toBe(true);
  expect(await registerReader(session, 'ha-bridge', '')).toBe(true);
  expect(sent.map(r => r.body)).toEqual([
    { kind: 'text', text: `NBTREAD1\napp=ha-bridge\nkey=${key.publicKey}\n` },
    { kind: 'text', text: 'NBTREAD1\napp=ha-bridge\nkey=\n' }]);
  expect(() => readerBody('ha-bridge', '04ab')).toThrow();
  expect(() => readerBody('ha\nbridge', '')).toThrow();
});

it('tells an older manager from a refused key', async () => {
  for (const [status, body] of [[404, 'ERR route\n'], [400, 'ERR route\n'], [400, 'ERR invalid-request\n']] as const) {
    expect(await registerReader(answering(status, body).session, 'ha-bridge', key.publicKey)).toBe(false);
  }
  for (const [status, body] of [[400, 'ERR request\n'], [503, 'ERR request\n'], [403, 'ERR authentication\n']] as const) {
    await expect(registerReader(answering(status, body).session, 'ha-bridge', key.publicKey)).rejects.toThrow(CarError);
  }
});

it('takes only well-formed stored states', async () => {
  const id = (n: number) => String(n).repeat(16);
  const good = { [id(1)]: { key: 'ab'.repeat(32) }, [id(2)]: { owed: true }, [id(3)]: { old: '0.57.0' } };
  await saveReaders(good);
  expect(await loadReaders()).toEqual(good);
  mockStorage.set('ha.readers', JSON.stringify({ ...good, [id(4)]: { key: 'zz' }, [id(5)]: { old: 'x'.repeat(33) }, other: { owed: true }, [id(6)]: null }));
  expect(await loadReaders()).toEqual(good);
  mockStorage.set('ha.readers', '{');
  expect(await loadReaders()).toEqual({});
  await saveReaders({});
  expect(mockStorage.has('ha.readers')).toBe(false);
});
