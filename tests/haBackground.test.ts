// SPDX-License-Identifier: MPL-2.0
/** The Home Assistant forward while the app is not in front: when it may start, what ends it, and
 * that it looks for a lost car without ever joining a network. */
import { HA_GONE_MS, HA_LOOK_MS, createBackground, type BackgroundHost, type BackgroundInputs } from '../src/car/haBackground';
import type { CarRecord } from '../src/store/cars';

const car = { id: '0123456789abcdef', name: 'My BMW' } as CarRecord;
const other = { id: 'fedcba9876543210', name: 'Mini' } as CarRecord;
const LINKED: BackgroundInputs = { wanted: true, front: true, cars: [car, other], linked: { id: car.id, bridge: true },
  status: { sent: 0 } };

function setup(allowed = true) {
  const host = {
    start: jest.fn(() => allowed), show: jest.fn(), end: jest.fn(), keep: jest.fn(), reuse: jest.fn(async () => undefined),
    notice: jest.fn((status, name: string) => `${name}: ${status.waiting ?? 'sending'}`),
  } satisfies BackgroundHost;
  const onEnd = jest.fn();
  const background = createBackground({ now: () => Date.now(), onEnd });
  background.setHost(host);
  /** Linked in front with values: running. */
  const run = () => {
    background.update(LINKED);
    background.answered(true);
    background.update(LINKED);
    expect(background.running()).toBe(true);
  };
  return { background, host, onEnd, run };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it('starts in front, once the linked car gave values, and keeps its link', () => {
  const { background, host } = setup();
  background.update(LINKED);
  expect(background.running()).toBe(false);
  background.answered(true);
  // Each of these alone keeps it off.
  for (const change of [{ wanted: false }, { front: false }, { linked: { id: car.id, bridge: false } }, { cars: [other] }]) {
    background.update({ ...LINKED, ...change });
    expect(host.start).not.toHaveBeenCalled();
  }
  background.update(LINKED);
  expect(host.start).toHaveBeenCalledWith('My BMW: sending');
  expect(host.keep).toHaveBeenCalledWith(car.id);
  background.update({ ...LINKED, front: false });
  expect(background.running()).toBe(true);
  expect(host.start).toHaveBeenCalledTimes(1);
});

it('does nothing without Android’s service, or when Android refuses it', () => {
  const none = createBackground({ now: () => Date.now(), onEnd: jest.fn() });
  none.update(LINKED);
  none.answered(true);
  none.update(LINKED);
  expect(none.running()).toBe(false);
  const { background, host } = setup(false);
  background.update(LINKED);
  background.answered(true);
  background.update(LINKED);
  expect(host.start).toHaveBeenCalled();
  expect(background.running()).toBe(false);
  expect(host.keep).not.toHaveBeenCalled();
  jest.advanceTimersByTime(HA_GONE_MS);
  expect(host.reuse).not.toHaveBeenCalled();
});

it('ends when turned off, the car is forgotten, lost its HA Bridge, or another is linked behind the screen', () => {
  for (const change of [{ wanted: false }, { cars: [other] }, { linked: { id: car.id, bridge: false } },
    { linked: { id: other.id, bridge: true } }]) {
    const { background, host, onEnd, run } = setup();
    run();
    background.update({ ...LINKED, front: false, ...change });
    expect(background.running()).toBe(false);
    expect(host.keep).toHaveBeenLastCalledWith(undefined);
    expect(host.end).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(HA_GONE_MS);
    expect(host.end).toHaveBeenCalledTimes(1);
  }
});

it('goes on with another car linked in front', () => {
  const { background, host, run } = setup();
  run();
  background.update({ ...LINKED, linked: { id: other.id, bridge: true } });
  expect(background.running()).toBe(true);
  expect(host.keep).toHaveBeenLastCalledWith(other.id);
  expect(host.show).toHaveBeenLastCalledWith('Mini: sending');
});

it('stays ended after Stop until the car is linked anew', () => {
  const { background, host, run } = setup();
  run();
  background.stop();
  expect(host.end).toHaveBeenCalledTimes(1);
  background.answered(true);
  background.update(LINKED);
  expect(background.running()).toBe(false);
  background.update({ ...LINKED, linked: undefined });
  background.update(LINKED);
  background.answered(true);
  background.update(LINKED);
  expect(background.running()).toBe(true);
});

it('looks for a lost car every 30 s and ends 10 minutes after its last values', async () => {
  const { background, host, run } = setup();
  run();
  const lost = { ...LINKED, front: false, linked: undefined, status: { sent: 0, waiting: 'link' as const } };
  background.update(lost);
  expect(host.show).toHaveBeenCalledWith('My BMW: link');
  await jest.advanceTimersByTimeAsync(HA_LOOK_MS);
  expect(host.reuse).toHaveBeenCalledWith(car);
  // It came back: the 10 minutes start again.
  await jest.advanceTimersByTimeAsync(HA_GONE_MS - 2 * HA_LOOK_MS);
  background.answered(true);
  await jest.advanceTimersByTimeAsync(HA_GONE_MS - 1);
  expect(background.running()).toBe(true);
  await jest.advanceTimersByTimeAsync(HA_LOOK_MS);
  expect(background.running()).toBe(false);
  expect(host.end).toHaveBeenCalledTimes(1);
});

it('waits while the locked phone cannot ask a car that answers', async () => {
  const { background, host, run } = setup();
  run();
  for (let at = 0; at < 3 * HA_GONE_MS; at += HA_LOOK_MS) {
    await jest.advanceTimersByTimeAsync(HA_LOOK_MS);
    background.answered(false);
  }
  expect(background.running()).toBe(true);
  expect(host.end).not.toHaveBeenCalled();
  // Locked answers alone never start it.
  const second = setup();
  second.background.update(LINKED);
  second.background.answered(false);
  second.background.update(LINKED);
  expect(second.host.start).not.toHaveBeenCalled();
});
