// SPDX-License-Identifier: MPL-2.0
/** The car's Wi-Fi as this app holds it, for the screens: one car at a time. */
import { useSyncExternalStore } from 'react';
import { CarLink } from '../../modules/car-link';
import { t } from '../i18n';

export type Connection = { state: 'none' | 'joining' | 'connected'; ssid?: string; carId?: string; problem?: string; method?: 'usb' | 'wifi' };
export type HttpActivity = { active: boolean; carId?: string };

const HTTP_GRACE_MS = 250;

let current: Connection = { state: 'none' };
const listeners = new Set<() => void>();

let http: HttpActivity = { active: false };
let inFlight = 0;
let activeCarId: string | undefined;
let idleHttpTimer: ReturnType<typeof setTimeout> | undefined;
const httpListeners = new Set<() => void>();

function publishHttp(next: HttpActivity): void {
  if (next.active === http.active && next.carId === http.carId) return;
  http = next;
  httpListeners.forEach(listener => listener());
}

/** Identifies which car owns ongoing HTTP requests (needed for desk cars with no Wi-Fi SSID). */
export function setActiveRequestCar(carId?: string): void {
  activeCarId = carId;
  if (http.active && carId) publishHttp({ active: true, carId });
}

/** Marks an HTTP request to the car as started. */
export function beginHttpRequest(): void {
  inFlight++;
  if (idleHttpTimer) {
    clearTimeout(idleHttpTimer);
    idleHttpTimer = undefined;
  }
  publishHttp({ active: true, carId: activeCarId ?? http.carId ?? current.carId });
}

/** Marks an HTTP request to the car as finished, with a short grace window across sequential calls. */
export function endHttpRequest(): void {
  inFlight = Math.max(0, inFlight - 1);
  if (inFlight === 0 && !idleHttpTimer) {
    idleHttpTimer = setTimeout(() => {
      idleHttpTimer = undefined;
      if (inFlight === 0) publishHttp({ active: false });
    }, HTTP_GRACE_MS);
  }
}

export function currentHttpActivity(): HttpActivity {
  return http;
}

function subscribeHttp(listener: () => void): () => void {
  httpListeners.add(listener);
  return () => {
    httpListeners.delete(listener);
  };
}

export function useHttpActivity(): HttpActivity {
  return useSyncExternalStore(subscribeHttp, currentHttpActivity);
}

/** Clears tracked HTTP activity and pending timers (for tests). */
export function resetHttpActivity(): void {
  if (idleHttpTimer) {
    clearTimeout(idleHttpTimer);
    idleHttpTimer = undefined;
  }
  inFlight = 0;
  activeCarId = undefined;
  publishHttp({ active: false });
}

export function setConnection(next: Connection): void {
  current = next;
  listeners.forEach(listener => listener());
}

export function currentConnection(): Connection {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useConnection(): Connection {
  return useSyncExternalStore(subscribe, currentConnection);
}

/** Notifies `listener` whenever the car's network state changes. */
export function subscribeConnection(listener: (connection: Connection) => void): () => void {
  const wrapped = () => listener(current);
  listeners.add(wrapped);
  return () => {
    listeners.delete(wrapped);
  };
}

// Android may drop the network without the app asking: say so.
CarLink.addListener?.('onNetwork', event => {
  if (current.method === 'usb') return;
  if (event.state === 'connected') {
    if (current.ssid) setConnection({ state: 'connected', ssid: current.ssid, carId: current.carId });
  } else if (current.state !== 'joining') {
    setConnection({ state: 'none', ssid: current.ssid, carId: current.carId,
      problem: event.state === 'lost' ? t('op.wifiLost') : undefined });
  }
});
