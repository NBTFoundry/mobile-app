// SPDX-License-Identifier: MPL-2.0
/** HA Bridge's rows on its phone page, and what goes to Home Assistant for them. */
import type { Widget } from '../src/protocol/companion';
import { HA_MARKER, readHaRows } from '../src/protocol/haBridge';
import {
  HaError, callHa, carSlug, checkHaToken, checkHaUrl, haPosition, haStates, haTracker, pingRequest, placeState, readZones,
  stateRequest, testHa, zonesRequest, type Fetcher, type HaZone,
} from '../src/protocol/homeAssistant';

const text = (t: string): Widget => ({ kind: 'text', text: t });
const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.abcdefghijklmnop.qrstuvwxyz';

const codeOf = (run: () => unknown): string | undefined => {
  try {
    run();
  } catch (error) {
    return error instanceof HaError ? error.code : 'other';
  }
  return undefined;
};

describe('the page', () => {
  it('reads the known values after the marker, as the car wrote them', () => {
    const widgets: Widget[] = [
      { kind: 'title', text: 'HA Bridge' }, text('fuel_level=1'), text('Values for Home Assistant'), text(HA_MARKER),
      text('fuel_level=38'), text('latitude=48.137154'), text('outside_temperature=-4.5'), text('odometer=012345'),
      { kind: 'button', id: 'x', label: 'speed=3' }, text('doors_open=0'),
    ];
    expect(readHaRows(widgets)).toEqual([
      { key: 'fuel_level', value: '38' }, { key: 'latitude', value: '48.137154' },
      { key: 'outside_temperature', value: '-4.5' }, { key: 'odometer', value: '012345' }, { key: 'doors_open', value: '0' },
    ]);
  });

  it('has nothing without the marker', () => {
    expect(readHaRows([text('fuel_level=38'), text('nbt-ha=2'), text('speed=50')])).toEqual([]);
    expect(readHaRows([])).toEqual([]);
  });

  it('leaves out malformed rows, unknown keys and a second value for a key', () => {
    const junk = ['fuel_level', 'fuel_level=', '=5', 'Fuel_level=5', 'fuel_level=5.', 'fuel_level=.5', 'fuel_level=1e3',
      'fuel_level=+5', 'fuel_level= 5', 'fuel_level=5 ', 'fuel-level=5', '_speed=5', 'speed=--5', 'speed=5,0',
      `${'a'.repeat(33)}=1`, 'constructor=1', 'tyre_pressure=2.4', 'speed=nan'];
    expect(readHaRows([text(HA_MARKER), ...junk.map(text), text('speed=88'), text('speed=99'), text('battery=-0')]))
      .toEqual([{ key: 'speed', value: '88' }, { key: 'battery', value: '-0' }]);
  });
});

describe('entities', () => {
  it('names the car in lower case with _ for the rest', () => {
    expect(carSlug('My BMW')).toBe('my_bmw');
    expect(carSlug('  Supra GR — 2021!! ')).toBe('supra_gr_2021');
    expect(carSlug('Zoé')).toBe('zo');
    expect(carSlug('__X__')).toBe('x');
    expect(carSlug('日本の車')).toBe('nbt_car');
    expect(carSlug('')).toBe('nbt_car');
  });

  it('gives each value its unit and classes', () => {
    const states = haStates('My BMW', [
      { key: 'fuel_level', value: '38' }, { key: 'odometer', value: '12345' }, { key: 'latitude', value: '48.137154' },
      { key: 'longitude', value: '-11.5' }, { key: 'doors_open', value: '1' },
    ]);
    expect(states).toEqual([
      { entityId: 'sensor.my_bmw_fuel_level', state: '38', attributes: { friendly_name: 'My BMW fuel level',
        unit_of_measurement: 'L', device_class: 'volume_storage', state_class: 'measurement' } },
      { entityId: 'sensor.my_bmw_odometer', state: '12345', attributes: { friendly_name: 'My BMW odometer',
        unit_of_measurement: 'km', device_class: 'distance', state_class: 'total_increasing' } },
      { entityId: 'sensor.my_bmw_latitude', state: '48.137154', attributes: { friendly_name: 'My BMW latitude',
        unit_of_measurement: '°' } },
      { entityId: 'sensor.my_bmw_longitude', state: '-11.5', attributes: { friendly_name: 'My BMW longitude',
        unit_of_measurement: '°' } },
      { entityId: 'sensor.my_bmw_doors_open', state: '1', attributes: { friendly_name: 'My BMW doors open',
        unit_of_measurement: 'doors', state_class: 'measurement' } },
    ]);
    const temperature = haStates('M', [{ key: 'coolant_temperature', value: '90' }, { key: 'speed', value: '50' },
      { key: 'battery', value: '80' }, { key: 'electric_range', value: '30' }]);
    expect(temperature.map(s => [s.attributes.unit_of_measurement, s.attributes.device_class, s.attributes.state_class]))
      .toEqual([['°C', 'temperature', 'measurement'], ['km/h', 'speed', 'measurement'], ['%', 'battery', 'measurement'],
        ['km', 'distance', 'measurement']]);
  });

  it('puts the car on the map only with both numbers in range', () => {
    const tracker = (rows: { key: 'latitude' | 'longitude'; value: string }[]) =>
      haPosition(rows) !== undefined;
    expect(tracker([{ key: 'latitude', value: '48.1' }])).toBe(false);
    expect(tracker([{ key: 'latitude', value: '91' }, { key: 'longitude', value: '2' }])).toBe(false);
    expect(tracker([{ key: 'latitude', value: '-90' }, { key: 'longitude', value: '180' }])).toBe(true);
  });
});

describe('the place of the car', () => {
  const home: HaZone = { state: 'home', latitude: 48.1, longitude: 11.5, radius: 100 };
  const town: HaZone = { state: 'Town', latitude: 48.1, longitude: 11.5, radius: 5000 };
  const work: HaZone = { state: 'Work', latitude: 48.2, longitude: 11.5, radius: 200 };

  it('is the smallest zone around it, not_home outside all, unknown only without the zones', () => {
    const zones = [town, home, work];
    expect(placeState({ latitude: 48.1008, longitude: 11.5 }, zones)).toBe('home'); // 89 m away
    expect(placeState({ latitude: 48.101, longitude: 11.5 }, zones)).toBe('Town'); // 111 m
    expect(placeState({ latitude: 48.2, longitude: 11.502 }, zones)).toBe('Work'); // 148 m, on a shorter degree
    expect(placeState({ latitude: 47, longitude: 11.5 }, zones)).toBe('not_home');
    expect(placeState({ latitude: 47, longitude: 11.5 }, [])).toBe('not_home');
    expect(placeState({ latitude: 48.1, longitude: 11.5 }, undefined)).toBe('unknown');
    // Of two equal zones, the nearer.
    expect(placeState({ latitude: 48.1004, longitude: 11.5 }, [{ ...home, state: 'Far', latitude: 48.0998 }, home])).toBe('home');
  });

  it('is the state of the tracker, its position in the attributes', () => {
    expect(haTracker('My BMW', { latitude: 48.1, longitude: 11.5 }, [home])).toEqual({ entityId: 'device_tracker.my_bmw',
      state: 'home', attributes: { latitude: 48.1, longitude: 11.5, source_type: 'gps', friendly_name: 'My BMW' } });
  });

  it('reads the zones of Home Assistant, passive and malformed ones left out', () => {
    const request = zonesRequest('https://h.example.com', TOKEN);
    expect(request).toMatchObject({ url: 'https://h.example.com/api/template', method: 'POST' });
    expect(JSON.parse(request.body!)).toEqual({ template: expect.stringContaining('states.zone') });
    expect(readZones(JSON.stringify([
      ['zone.home', 'Our house', 48.1, 11.5, 100, false], ['zone.work', 'Work', 48.2, 11.5, 200.5, false],
      ['zone.quiet', 'Quiet', 48, 11, 100, true], ['zone.gone', 'Gone', null, null, null, false], ['zone.x', '', 1, 1, 1, false],
      ['zone.long', 'n'.repeat(256), 1, 1, 1, false], ['zone.flat', 'Flat', 1, 1, 0, false], ['zone.off', 'Off', 91, 1, 1, false], 7,
    ]))).toEqual([{ state: 'home', latitude: 48.1, longitude: 11.5, radius: 100 },
      { state: 'Work', latitude: 48.2, longitude: 11.5, radius: 200.5 }]);
    expect(readZones('[]')).toEqual([]);
    for (const bad of ['', '{}', 'null', '<html>', `[${' '.repeat(70_000)}]`]) expect(() => readZones(bad)).toThrow(HaError);
  });
});

describe('the address', () => {
  it('takes an HTTPS address of the internet, made plain', () => {
    expect(checkHaUrl(' https://Home.Example.com/ ')).toBe('https://home.example.com');
    expect(checkHaUrl('home.example.com:8123')).toBe('https://home.example.com:8123');
    expect(checkHaUrl('https://abc.ui.nabu.casa//')).toBe('https://abc.ui.nabu.casa');
    expect(checkHaUrl('https://example.com./ha/')).toBe('https://example.com/ha');
    expect(checkHaUrl('HTTPS://93.184.216.34:443')).toBe('https://93.184.216.34:443');
    expect(checkHaUrl('https://[2001:db8::1]:8443')).toBe('https://[2001:db8::1]:8443');
    expect(checkHaUrl('https://ha.tail1234.ts.net')).toBe('https://ha.tail1234.ts.net');
  });

  it.each([
    ['http://home.example.com', 'not-https'], ['ftp://home.example.com', 'not-https'],
    ['https://user:pass@home.example.com', 'credentials'], ['https://token@home.example.com', 'credentials'],
    ['https://192.168.1.10:8123', 'local'], ['https://10.0.0.2', 'local'], ['https://172.20.1.1', 'local'],
    ['https://127.0.0.1', 'local'], ['https://169.254.0.9', 'local'], ['https://homeassistant:8123', 'local'],
    ['https://homeassistant.local:8123', 'local'], ['https://ha.lan', 'local'], ['https://localhost', 'local'],
    ['https://ha.home.arpa', 'local'], ['https://[::1]', 'local'], ['https://[fd00::5]', 'local'], ['https://[fe80::1]', 'local'],
    ['', 'bad-url'], ['   ', 'bad-url'], ['https://', 'bad-url'], ['https://home example.com', 'bad-url'],
    ['https://home.example.com?x=1', 'bad-url'], ['https://home.example.com/#a', 'bad-url'],
    ['https://home.example.com:0', 'bad-url'], ['https://home.example.com:70000', 'bad-url'],
    ['https://-bad.example.com', 'bad-url'], ['https://300.1.1.1', 'bad-url'], ['https://1.2.3', 'bad-url'],
    ['https://ex_ample.com', 'bad-url'], ['https://[nothex]', 'bad-url'], [`https://a.com/${'x'.repeat(200)}`, 'bad-url'],
    ['https://home.example.com/a b', 'bad-url'],
  ])('refuses %s', (url, code) => expect(codeOf(() => checkHaUrl(url))).toBe(code));
});

it('takes a token as pasted, without spaces around it', () => {
  expect(checkHaToken(`  ${TOKEN}\n`)).toBe(TOKEN);
  for (const bad of ['', 'short', `${TOKEN} x`, `${TOKEN}é`, 'x'.repeat(1025)]) expect(codeOf(() => checkHaToken(bad))).toBe('bad-token');
});

describe('requests', () => {
  it('sets a state with the token in the header and the JSON body', () => {
    const [state] = haStates('My BMW', [{ key: 'speed', value: '88.5' }]);
    expect(stateRequest('https://ha.example.com', TOKEN, state!)).toEqual({
      url: 'https://ha.example.com/api/states/sensor.my_bmw_speed', method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: '88.5', attributes: { friendly_name: 'My BMW speed', unit_of_measurement: 'km/h',
        device_class: 'speed', state_class: 'measurement' } }),
    });
    expect(pingRequest('https://ha.example.com/x', TOKEN)).toEqual({ url: 'https://ha.example.com/x/api/', method: 'GET',
      headers: { Authorization: `Bearer ${TOKEN}` } });
  });

  const answer = (status: number, body = ''): Fetcher => async () => ({ status, ok: status >= 200 && status < 300,
    text: async () => body });
  const request = pingRequest('https://ha.example.com', TOKEN);

  it('passes the request to fetch without cookies, and reads the answer only when asked', async () => {
    const fetcher = jest.fn(answer(201, 'ignored'));
    expect(await callHa(stateRequest('https://h.example.com', TOKEN, haStates('C', [{ key: 'battery', value: '5' }])[0]!),
      false, fetcher)).toBe('');
    expect(fetcher).toHaveBeenCalledWith('https://h.example.com/api/states/sensor.c_battery', expect.objectContaining({
      method: 'POST', credentials: 'omit', headers: expect.objectContaining({ Authorization: `Bearer ${TOKEN}` }),
      signal: expect.any(AbortSignal) }));
    expect(await callHa(request, true, answer(200, '{"message":"API running."}'))).toBe('{"message":"API running."}');
  });

  it.each([
    [401, 'unauthorized'], [403, 'unauthorized'], [404, 'not-found'], [500, 'status'], [302, 'status'],
  ])('maps status %d to %s', async (status, code) => {
    await expect(callHa(request, false, answer(status))).rejects.toMatchObject({ code, status });
  });

  it('maps no connection and no answer in time', async () => {
    await expect(callHa(request, false, async () => { throw new TypeError('Network request failed: secret'); }))
      .rejects.toEqual(new HaError('network'));
    jest.useFakeTimers();
    try {
      const hanging: Fetcher = (_url, init) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
      const call = callHa(request, false, hanging, 8000);
      const seen = expect(call).rejects.toEqual(new HaError('timeout'));
      jest.advanceTimersByTime(8000);
      await seen;
    } finally {
      jest.useRealTimers();
    }
  });

  it('tests that Home Assistant answers', async () => {
    await expect(testHa('https://ha.example.com', TOKEN, answer(200, '{"message": "API running."}'))).resolves.toBeUndefined();
    for (const body of ['<html>', '{"message":"Hello"}', 'null', `{"message":"API running.","x":"${'y'.repeat(5000)}"}`]) {
      await expect(testHa('https://ha.example.com', TOKEN, answer(200, body))).rejects.toEqual(new HaError('reply'));
    }
    await expect(testHa('https://ha.example.com', TOKEN, answer(401))).rejects.toMatchObject({ code: 'unauthorized' });
  });
});
