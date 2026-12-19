// SPDX-License-Identifier: MPL-2.0
/** HA Bridge's values on its phone page (NBTFoundry/nf-ha-bridge, README "The phone page"): a text
 * `nbt-ha=1`, then one text per value, `key=value` (`fuel_level=38`, `latitude=48.137154`). Only
 * texts after the marker count; a malformed one is left out, and so is a key this app does not
 * know (a newer HA Bridge may add some). Keys are never renamed: HA Bridge adds new ones only,
 * this file first. */
import type { Widget } from './companion';

export const HA_BRIDGE_APP = 'ha-bridge';
export const HA_MARKER = 'nbt-ha=1';
const ROW = /^([a-z][a-z0-9_]{0,31})=(-?[0-9]+(?:\.[0-9]+)?)$/;

/** How Home Assistant shows a value: its unit, device class and state class. */
export type HaSensor = { unit: string; deviceClass?: string; stateClass?: 'measurement' | 'total_increasing' };

const TEMPERATURE: HaSensor = { unit: '°C', deviceClass: 'temperature', stateClass: 'measurement' };
const RANGE: HaSensor = { unit: 'km', deviceClass: 'distance', stateClass: 'measurement' };

export const HA_SENSORS = {
  fuel_level: { unit: 'L', deviceClass: 'volume_storage', stateClass: 'measurement' },
  fuel_range: RANGE,
  electric_range: RANGE,
  odometer: { unit: 'km', deviceClass: 'distance', stateClass: 'total_increasing' },
  battery: { unit: '%', deviceClass: 'battery', stateClass: 'measurement' },
  outside_temperature: TEMPERATURE,
  inside_temperature: TEMPERATURE,
  coolant_temperature: TEMPERATURE,
  oil_temperature: TEMPERATURE,
  speed: { unit: 'km/h', deviceClass: 'speed', stateClass: 'measurement' },
  latitude: { unit: '°' },
  longitude: { unit: '°' },
  doors_open: { unit: 'doors', stateClass: 'measurement' },
} as const satisfies Record<string, HaSensor>;

export type HaKey = keyof typeof HA_SENSORS;
/** `value` as the car wrote it: Home Assistant takes a state as text. */
export type HaRow = { key: HaKey; value: string };

const isKey = (key: string): key is HaKey => Object.prototype.hasOwnProperty.call(HA_SENSORS, key);

/** The known values after the marker, each key once (the first); none without the marker. */
export function readHaRows(widgets: readonly Widget[]): HaRow[] {
  const rows: HaRow[] = [];
  let marked = false;
  for (const widget of widgets) {
    if (widget.kind !== 'text') continue;
    if (!marked) {
      marked = widget.text === HA_MARKER;
      continue;
    }
    const match = ROW.exec(widget.text);
    const key = match?.[1], value = match?.[2];
    if (!key || !value || !isKey(key) || !Number.isFinite(Number(value)) || rows.some(r => r.key === key)) continue;
    rows.push({ key, value });
  }
  return rows;
}
