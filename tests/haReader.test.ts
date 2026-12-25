// SPDX-License-Identifier: MPL-2.0
/** When the reader key is made, given to the car, used and taken back (car/haReader.ts). */
import { createReader, READER_RETRY_MS, type ReaderDeps } from '../src/car/haReader';
import type { CarRecord } from '../src/store/cars';
import type { ReaderStates } from '../src/store/haReader';

const manager = (version: string) => ({ version, sequence: '1', formats: [2], packages: [2] });
const car = { id: '0123456789abcdef', name: 'My BMW', keyAlias: 'car-0123456789abcdef', manager: manager('0.58.0') } as CarRecord;
const other = { ...car, id: 'fedcba9876543210' } as CarRecord;

function phone(saved: ReaderStates = {}) {
  let made = 0;
  const world = { now: 0, saved };
  const deps = {
    now: () => world.now,
    load: jest.fn(async () => world.saved),
    save: jest.fn(async (states: ReaderStates) => { world.saved = states; }),
    create: jest.fn(async () => `public${++made}`),
    remove: jest.fn(async (_id: string) => undefined),
    register: jest.fn<ReturnType<ReaderDeps['register']>, Parameters<ReaderDeps['register']>>(async () => 'done'),
    read: jest.fn<ReturnType<ReaderDeps['read']>, Parameters<ReaderDeps['read']>>(async () => ({ widgets: [] })),
    keyId: (key: string) => `id-${key}`,
    locked: (error: unknown) => error === 'locked',
    onChange: jest.fn(),
  };
  return { reader: createReader(deps), deps, world };
}
const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
const on = { wanted: true, cars: [car], linked: car };
const off = { ...on, wanted: false };

it('makes one key, gives it to the car once, and reads with it', async () => {
  const { reader, deps, world } = phone();
  reader.update(on);
  await settle();
  expect(deps.create).not.toHaveBeenCalled(); // nothing before the car gave values
  expect(await reader.read(car)).toBeUndefined();
  for (let i = 0; i < 3; i++) { reader.ensure(car); await settle(); }
  expect(deps.create).toHaveBeenCalledTimes(1);
  expect(deps.register.mock.calls).toEqual([[car, 'public1']]);
  expect(world.saved).toEqual({ [car.id]: { key: 'id-public1' } });
  expect(await reader.read(car)).toEqual({ widgets: [] });
  expect(deps.read).toHaveBeenCalledWith(car, 'id-public1');
});

it('goes on with the saved key after a restart', async () => {
  const { reader, deps } = phone({ [car.id]: { key: 'saved' } });
  reader.update(on);
  reader.ensure(car);
  await settle();
  expect(deps.create).not.toHaveBeenCalled();
  expect(await reader.read(car)).toEqual({ widgets: [] });
});

it('deletes the key when turned off, and on the car once a link is there', async () => {
  const { reader, deps, world } = phone({ [car.id]: { key: 'saved' } });
  reader.update({ ...off, linked: undefined });
  await settle();
  expect(deps.remove).toHaveBeenCalledWith(car.id);
  expect(deps.register).not.toHaveBeenCalled();
  expect(world.saved).toEqual({ [car.id]: { owed: true } });
  expect(await reader.read(car)).toBeUndefined();
  // The phone locked, or the car busy: later, not at every change.
  deps.register.mockRejectedValue('locked');
  reader.update(off);
  await settle();
  reader.update(off);
  await settle();
  expect(deps.register).toHaveBeenCalledTimes(1);
  deps.register.mockResolvedValue('done');
  world.now += READER_RETRY_MS;
  reader.update(off);
  await settle();
  expect(deps.register).toHaveBeenLastCalledWith(car, '');
  expect(world.saved).toEqual({});
  reader.update(off);
  await settle();
  expect(deps.register).toHaveBeenCalledTimes(2);
});

it('reads nothing with the key from the moment it is turned off', async () => {
  const { reader, deps } = phone({ [car.id]: { key: 'saved' } });
  reader.update(on);
  await settle();
  reader.update(off);
  expect(await reader.read(car)).toBeUndefined();
  expect(deps.read).not.toHaveBeenCalled();
});

it('leaves no key when it is turned off while the car takes it', async () => {
  const { reader, deps, world } = phone();
  let answer!: (value: 'done') => void;
  deps.register.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
  reader.update(on);
  reader.ensure(car);
  await settle();
  expect(world.saved).toEqual({ [car.id]: { owed: true } }); // a restart now still removes it
  reader.update(off);
  answer('done');
  await settle();
  expect(deps.remove).toHaveBeenCalledWith(car.id);
  expect(deps.register).toHaveBeenLastCalledWith(car, '');
  expect(world.saved).toEqual({});
});

it('deletes a forgotten car’s key and leaves the others', async () => {
  const { reader, deps, world } = phone({ [car.id]: { key: 'a' }, [other.id]: { key: 'b' } });
  reader.update({ wanted: true, cars: [car] });
  await settle();
  expect(deps.remove.mock.calls).toEqual([[other.id]]);
  expect(world.saved).toEqual({ [car.id]: { key: 'a' } });
});

it('gives a car that refuses the key a new one at the next unlocked read only', async () => {
  const { reader, deps } = phone({ [car.id]: { key: 'saved' } });
  reader.update(on);
  deps.read.mockResolvedValue('refused');
  for (let i = 0; i < 5; i++) expect(await reader.read(car)).toBeUndefined();
  expect(deps.read).toHaveBeenCalledTimes(1);
  expect(deps.remove).toHaveBeenCalledWith(car.id);
  expect(deps.register).not.toHaveBeenCalled();
  reader.ensure(car);
  await settle();
  expect(deps.register.mock.calls).toEqual([[car, 'public1']]);
});

it('keeps the key when the car does not answer', async () => {
  const { reader, deps } = phone({ [car.id]: { key: 'saved' } });
  reader.update(on);
  deps.read.mockResolvedValueOnce({ car: 'problem' });
  expect(await reader.read(car)).toEqual({ car: 'problem' });
  expect(await reader.read(car)).toEqual({ widgets: [] });
  expect(deps.remove).not.toHaveBeenCalled();
});

it('asks an older manager once for each version', async () => {
  const { reader, deps, world } = phone();
  const old = { ...car, manager: manager('0.57.0') } as CarRecord;
  deps.register.mockResolvedValue('old');
  reader.update({ ...on, cars: [old] });
  expect(reader.old(old)).toBe(true); // known by its version before it is asked
  for (let i = 0; i < 3; i++) { reader.ensure(old); await settle(); }
  expect(deps.register).toHaveBeenCalledTimes(1);
  expect(deps.remove).toHaveBeenCalledWith(car.id);
  expect(world.saved).toEqual({ [car.id]: { old: '0.57.0' } });
  expect(reader.old(old)).toBe(true);
  expect(reader.old(car)).toBe(false);
  deps.register.mockResolvedValue('done');
  reader.ensure(car);
  await settle();
  expect(world.saved).toEqual({ [car.id]: { key: 'id-public2' } });
  expect(reader.old(old)).toBe(false); // it took the key, whatever its version says
});

it('tells an older manager by its version', () => {
  const { reader } = phone();
  const old = (version?: string | null) => reader.old({ ...car,
    manager: version === undefined ? undefined : version === null ? null : manager(version) } as CarRecord);
  expect(['0.9.0', '0.57.9', null].map(old)).toEqual([true, true, true]);
  expect(['0.58.0', '0.58.1', '1.0.0', undefined, 'dev'].map(old)).toEqual([false, false, false, false, false]);
});

it('waits before it tries again when the car could not store the key, not after a lock', async () => {
  const { reader, deps, world } = phone();
  deps.register.mockRejectedValue(new Error('503'));
  reader.update(on);
  for (let i = 0; i < 3; i++) { reader.ensure(car); await settle(); }
  expect(deps.register).toHaveBeenCalledTimes(1);
  expect(deps.remove).toHaveBeenCalledWith(car.id);
  world.now += READER_RETRY_MS;
  deps.register.mockRejectedValue('locked');
  reader.ensure(car);
  await settle();
  deps.register.mockResolvedValue('done');
  reader.ensure(car);
  await settle();
  expect(deps.register).toHaveBeenCalledTimes(3);
  expect(world.saved).toEqual({ [car.id]: { key: 'id-public3' } });
});

it('works from memory when storage fails', async () => {
  const { reader, deps } = phone();
  deps.save.mockRejectedValue(new Error('locked'));
  reader.update(on);
  reader.ensure(car);
  await settle();
  expect(await reader.read(car)).toEqual({ widgets: [] });
});
