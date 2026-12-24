// SPDX-License-Identifier: MPL-2.0
/** When the forward reads the car and what it sends to Home Assistant: changes, the 5-minute
 * refresh, the waits after the car or Home Assistant fail, the last failure kept, Send now, and
 * nothing when it may not. */
import {
  HA_IDLE_MS, HA_PAUSE_MS, HA_POLL_MS, HA_REFRESH_MS, createForwarder, type HaForwardStatus, type HaInputs, type HaPoll,
} from '../src/car/haForward';
import type { Widget } from '../src/protocol/companion';
import { HaError, type HaRequest } from '../src/protocol/homeAssistant';
import type { CarRecord } from '../src/store/cars';

const car = { id: '0123456789abcdef', name: 'My BMW' } as CarRecord;
const other = { id: 'fedcba9876543210', name: 'Mini' } as CarRecord;
const TOKEN = 'x'.repeat(40);
const ON: HaInputs = { on: true, url: 'https://ha.example.com', token: TOKEN, linked: true, car, active: true };

const page = (...rows: string[]): HaPoll => ({ widgets: ['nbt-ha=1', ...rows].map((text): Widget => ({ kind: 'text', text })) });

function setup() {
  let next: HaPoll = page('speed=50');
  const polls: CarRecord[] = [];
  const sent: HaRequest[] = [];
  const pending: { resolve: () => void; reject: (error: unknown) => void }[] = [];
  let hold = false;
  let fail: unknown;
  const asked: HaRequest[] = [];
  let zones: () => Promise<string> = async () => '[["zone.home","Home",48.1,11.5,100,false]]';
  const statuses: HaForwardStatus[] = [];
  const forwarder = createForwarder({
    poll: async c => { polls.push(c); return next; },
    send: request => {
      sent.push(request);
      if (fail) return Promise.reject(fail);
      if (!hold) return Promise.resolve();
      return new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
    },
    read: request => { asked.push(request); return zones(); },
    now: () => Date.now(),
    onStatus: status => statuses.push(status),
  });
  return {
    forwarder, polls, sent, pending, statuses, asked,
    giveZones: (answer: () => Promise<string>) => { zones = answer; },
    places: () => sent.filter(r => r.url.includes('/device_tracker.')).map(r => JSON.parse(r.body!).state as string),
    show: (poll: HaPoll) => { next = poll; },
    holdAnswers: (on: boolean) => { hold = on; },
    failWith: (error: unknown) => { fail = error; },
    entities: () => sent.map(r => r.url.replace('https://ha.example.com/api/states/', '')),
  };
}

const flush = () => jest.advanceTimersByTimeAsync(0);

beforeEach(() => jest.useFakeTimers({ now: new Date('2026-12-19T10:00:00Z') }));
afterEach(() => jest.useRealTimers());

it('reads the car every 5 s and sends a value when it changed', async () => {
  const f = setup();
  f.forwarder.update(ON);
  await flush();
  expect(f.polls).toEqual([car]);
  expect(f.entities()).toEqual(['sensor.my_bmw_speed']);
  expect(f.sent[0]!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  expect(JSON.parse(f.sent[0]!.body!)).toMatchObject({ state: '50' });
  await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  expect(f.polls).toHaveLength(2);
  expect(f.sent).toHaveLength(1); // unchanged
  f.show(page('speed=51', 'fuel_level=40'));
  await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  expect(f.entities().slice(1)).toEqual(['sensor.my_bmw_speed', 'sensor.my_bmw_fuel_level']);
  expect(f.forwarder.status()).toMatchObject({ sent: 3, lastSentAt: Date.now() });
  expect([f.forwarder.status().waiting, f.forwarder.status().car, f.forwarder.status().error]).toEqual([undefined, undefined, undefined]);
});

it('sends every value again after 5 minutes', async () => {
  const f = setup();
  f.show(page('speed=50', 'latitude=48.1', 'longitude=11.5'));
  f.forwarder.update(ON);
  await flush();
  expect(f.entities()).toEqual(['sensor.my_bmw_speed', 'sensor.my_bmw_latitude', 'sensor.my_bmw_longitude', 'device_tracker.my_bmw']);
  await jest.advanceTimersByTimeAsync(HA_REFRESH_MS - HA_POLL_MS);
  expect(f.sent).toHaveLength(4);
  await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  expect(f.sent).toHaveLength(8);
});

it('says where the car is, so that its place has a history', async () => {
  const f = setup();
  const at = (latitude: string) => f.show(page('speed=50', `latitude=${latitude}`, 'longitude=11.5'));
  at('48.1');
  f.forwarder.update(ON);
  await flush();
  expect(f.places()).toEqual(['home']);
  for (const latitude of ['48.2', '48.3', '48.1']) {
    at(latitude);
    await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  }
  expect(f.places()).toEqual(['home', 'not_home', 'not_home', 'home']);
  expect(f.asked.map(r => r.url)).toEqual(['https://ha.example.com/api/template']); // the zones once
  // A zone added in Home Assistant counts after 5 minutes.
  f.giveZones(async () => '[["zone.garage","Garage",48.1,11.5,50,false]]');
  await jest.advanceTimersByTimeAsync(HA_REFRESH_MS);
  expect(f.asked).toHaveLength(2);
  expect(f.places().at(-1)).toBe('Garage');
});

it('asks for no zones without a position', async () => {
  const f = setup();
  f.forwarder.update(ON);
  await jest.advanceTimersByTimeAsync(HA_REFRESH_MS);
  expect(f.asked).toEqual([]);
});

it('sends the other values without waiting for the zones, and the place without them when they fail', async () => {
  const f = setup();
  f.show(page('speed=50', 'latitude=48.1', 'longitude=11.5'));
  let refuse: (error: unknown) => void = () => undefined;
  f.giveZones(() => new Promise((_, reject) => { refuse = reject; }));
  f.forwarder.update(ON);
  await flush();
  expect(f.entities()).toContain('sensor.my_bmw_speed');
  expect(f.places()).toEqual([]);
  await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  expect(f.asked).toHaveLength(1); // one read at a time
  refuse(new HaError('status', 400));
  await flush();
  expect(f.places()).toEqual(['unknown']);
  expect(f.forwarder.status().error).toBeUndefined();
  // Asked again a minute later; a later failure keeps the zones.
  f.giveZones(async () => '[["zone.home","Home",48.1,11.5,100,false]]');
  await jest.advanceTimersByTimeAsync(HA_PAUSE_MS + HA_POLL_MS);
  expect(f.places()).toEqual(['unknown', 'home']);
  f.giveZones(async () => 'no list');
  await jest.advanceTimersByTimeAsync(HA_REFRESH_MS * 2);
  expect(new Set(f.places().slice(1))).toEqual(new Set(['home']));
});

it('drops the zones of an address no longer used, and a place found after it was turned off', async () => {
  const f = setup();
  f.show(page('latitude=48.1', 'longitude=11.5'));
  let answer: (text: string) => void = () => undefined;
  f.giveZones(() => new Promise(resolve => { answer = resolve; }));
  f.forwarder.update(ON);
  await flush();
  f.giveZones(async () => '[]');
  f.forwarder.update({ ...ON, url: 'https://ha2.example.com' });
  answer('[["zone.home","Home",48.1,11.5,100,false]]');
  await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  expect(f.places()).toEqual(['not_home']);
  expect(f.sent.filter(r => r.url.includes('device_tracker')).map(r => new URL(r.url).host)).toEqual(['ha2.example.com']);
  const g = setup();
  g.show(page('latitude=48.1', 'longitude=11.5'));
  g.giveZones(() => new Promise(resolve => { answer = resolve; }));
  g.forwarder.update(ON);
  await flush();
  g.forwarder.update({ ...ON, on: false });
  answer('[]');
  await flush();
  expect(g.places()).toEqual([]);
});

it('keeps one request at a time per entity', async () => {
  const f = setup();
  f.holdAnswers(true);
  f.forwarder.update(ON);
  await flush();
  f.show(page('speed=60'));
  await jest.advanceTimersByTimeAsync(HA_POLL_MS * 3);
  expect(f.sent).toHaveLength(1);
  f.pending.shift()!.resolve();
  await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  expect(f.sent).toHaveLength(2);
  expect(JSON.parse(f.sent[1]!.body!)).toMatchObject({ state: '60' });
});

it.each([
  [{ car: 'off' } as HaPoll, 'off'], [{ car: 'unsupported' } as HaPoll, 'unsupported'], [{ car: 'problem' } as HaPoll, 'problem'],
  [{ unheld: true } as HaPoll, undefined],
])('reads again after 30 s when the car gives no values (%#)', async (poll, said) => {
  const f = setup();
  f.show(poll);
  f.forwarder.update(ON);
  await flush();
  expect(f.forwarder.status().car).toBe(said);
  await jest.advanceTimersByTimeAsync(HA_IDLE_MS - 1);
  expect(f.polls).toHaveLength(1);
  f.show(page('speed=1'));
  await jest.advanceTimersByTimeAsync(1);
  expect(f.polls).toHaveLength(2);
  expect(f.entities()).toEqual(['sensor.my_bmw_speed']);
  expect(f.forwarder.status().car).toBeUndefined();
});

it('waits a minute after Home Assistant fails, then sends again', async () => {
  const f = setup();
  f.failWith(new HaError('unauthorized', 401));
  f.forwarder.update(ON);
  await flush();
  expect(f.forwarder.status()).toMatchObject({ error: 'unauthorized', errorStatus: 401, sent: 0 });
  await jest.advanceTimersByTimeAsync(HA_PAUSE_MS - 1);
  expect(f.polls).toHaveLength(1);
  expect(f.sent).toHaveLength(1);
  f.failWith(undefined);
  await jest.advanceTimersByTimeAsync(1);
  expect(f.polls).toHaveLength(2);
  expect(f.sent).toHaveLength(2);
  expect(f.forwarder.status()).toMatchObject({ sent: 1, lastSentAt: Date.now() });
  expect(f.forwarder.status().error).toBeUndefined();
  // The failure and when stay shown once values go through again.
  expect(f.forwarder.status().lastError).toEqual({ code: 'unauthorized', status: 401, at: Date.now() - HA_PAUSE_MS });
  // Anything else thrown is a network failure.
  f.failWith(new Error('raw'));
  f.show(page('speed=2'));
  await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  expect(f.forwarder.status().error).toBe('network');
  expect(f.forwarder.status().lastError).toEqual({ code: 'network', status: undefined, at: Date.now() });
});

it('sends every value at once on Send now, even unchanged, and settles when answered', async () => {
  const f = setup();
  f.show(page('speed=50', 'fuel_level=40'));
  f.forwarder.update(ON);
  await flush();
  expect(f.sent).toHaveLength(2);
  await jest.advanceTimersByTimeAsync(HA_POLL_MS - 1000);
  f.holdAnswers(true);
  let settled = false;
  const now = f.forwarder.sendNow().then(() => { settled = true; });
  await flush();
  expect(f.polls).toHaveLength(2);
  expect(f.entities().slice(2)).toEqual(['sensor.my_bmw_speed', 'sensor.my_bmw_fuel_level']);
  expect(settled).toBe(false);
  f.pending.splice(0).forEach(p => p.resolve());
  await now;
  expect(f.forwarder.status()).toMatchObject({ sent: 4, lastSentAt: Date.now() });
  // Reading goes on 5 s after Send now, not after the earlier read.
  f.holdAnswers(false);
  await jest.advanceTimersByTimeAsync(HA_POLL_MS - 1);
  expect(f.polls).toHaveLength(2);
  await jest.advanceTimersByTimeAsync(1);
  expect(f.polls).toHaveLength(3);
  expect(f.sent).toHaveLength(4); // unchanged again
});

it('cuts the wait after a failure short on Send now', async () => {
  const f = setup();
  f.failWith(new HaError('timeout'));
  f.forwarder.update(ON);
  await flush();
  expect(f.forwarder.status().error).toBe('timeout');
  f.failWith(undefined);
  await jest.advanceTimersByTimeAsync(1000);
  await f.forwarder.sendNow();
  expect(f.polls).toHaveLength(2);
  expect(f.sent).toHaveLength(2);
  expect(f.forwarder.status()).toMatchObject({ sent: 1, error: undefined });
  expect(f.forwarder.status().lastError).toMatchObject({ code: 'timeout' });
  // Another address: the old failure goes.
  f.forwarder.update({ ...ON, url: 'https://ha2.example.com' });
  expect(f.forwarder.status().lastError).toBeUndefined();
});

it('reads and sends nothing on Send now when it may not read', async () => {
  const f = setup();
  for (const inputs of [{ ...ON, on: false }, { ...ON, linked: false, car: undefined }, { ...ON, active: false }]) {
    f.forwarder.update(inputs);
    await f.forwarder.sendNow();
    await flush();
  }
  expect(f.polls).toEqual([]);
  expect(f.sent).toEqual([]);
});

it('reads and sends nothing while off, without a token, a link, HA Bridge or the app in front', async () => {
  const f = setup();
  for (const inputs of [{ ...ON, on: false }, { ...ON, token: undefined }, { ...ON, url: undefined },
    { ...ON, linked: false, car: undefined }, { ...ON, car: undefined }, { ...ON, active: false }]) {
    f.forwarder.update(inputs);
    await jest.advanceTimersByTimeAsync(HA_REFRESH_MS);
  }
  expect(f.polls).toEqual([]);
  expect(f.sent).toEqual([]);
  f.forwarder.update({ ...ON, on: false });
  expect(f.forwarder.status().waiting).toBe('off');
  f.forwarder.update({ ...ON, linked: false, car: undefined });
  expect(f.forwarder.status().waiting).toBe('link');
  f.forwarder.update({ ...ON, car: undefined });
  expect(f.forwarder.status().waiting).toBe('app');
});

it('stops in the background and when turned off, and goes on when back', async () => {
  const f = setup();
  f.forwarder.update(ON);
  await flush();
  f.forwarder.update({ ...ON, active: false });
  await jest.advanceTimersByTimeAsync(HA_POLL_MS * 4);
  expect(f.polls).toHaveLength(1);
  f.forwarder.update(ON);
  await flush();
  expect(f.polls).toHaveLength(2);
  expect(f.sent).toHaveLength(1); // the value did not change
  // A poll answered after the switch went off sends nothing.
  f.show(page('speed=70'));
  await jest.advanceTimersByTimeAsync(HA_POLL_MS - 1);
  f.forwarder.update({ ...ON, on: false });
  await jest.advanceTimersByTimeAsync(HA_POLL_MS * 4);
  expect(f.sent).toHaveLength(1);
  // On again: every value goes again.
  f.show(page('speed=50'));
  f.forwarder.update(ON);
  await flush();
  expect(f.sent).toHaveLength(2);
});

it('follows another car, and another address with every value again', async () => {
  const f = setup();
  f.forwarder.update(ON);
  await flush();
  f.forwarder.update({ ...ON, car: other });
  await flush();
  expect(f.polls).toEqual([car, other]);
  expect(f.entities()).toEqual(['sensor.my_bmw_speed', 'sensor.mini_speed']);
  f.forwarder.update({ ...ON, car: other, url: 'https://ha2.example.com' });
  await jest.advanceTimersByTimeAsync(HA_POLL_MS);
  expect(f.sent.map(r => r.url)).toContain('https://ha2.example.com/api/states/sensor.mini_speed');
});

it('drops an answer for an address no longer used', async () => {
  const f = setup();
  f.holdAnswers(true);
  f.forwarder.update(ON);
  await flush();
  f.forwarder.update({ ...ON, token: 'y'.repeat(40) });
  f.pending.shift()!.reject(new HaError('unauthorized', 401));
  await flush();
  expect(f.forwarder.status().error).toBeUndefined();
});
