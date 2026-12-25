// SPDX-License-Identifier: MPL-2.0
/** Home Assistant (More › Home Assistant): its address, whether the car's values go there, and
 * the long-lived access token, in SecureStore like the cars (this device only, no backup). One
 * setting for every car. The token leaves this file only for the forward and the test: screens
 * learn that one is saved, never the token. Stored data is checked when read. */
import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';
import { checkHaToken, checkHaUrl } from '../protocol/homeAssistant';
import { storeOptions } from './cars';

const SETTINGS = 'ha.settings';
const TOKEN = 'ha.token';

/** `token`: one is saved. `ready`: read from storage. `background`: go on sending while the app is
 * not in front (Android, haBackground.ts); it does nothing while `on` is off. */
export type HaSettings = { ready: boolean; url?: string; on: boolean; token: boolean; background?: boolean };

let settings: HaSettings = { ready: false, on: false, token: false };
let token: string | undefined;
let loading: Promise<void> | undefined;
const listeners = new Set<() => void>();

function publish(next: Omit<HaSettings, 'ready'>): void {
  settings = { ...next, ready: true };
  listeners.forEach(listener => listener());
}

function checked(raw: string | null): { url?: string; on: boolean; background?: boolean } {
  try {
    const value = JSON.parse(raw ?? 'null') as { url?: unknown; on?: unknown; background?: unknown } | null;
    const url = typeof value?.url === 'string' ? checkHaUrl(value.url) : undefined;
    return { url, on: !!url && value?.on === true, background: value?.background === true || undefined };
  } catch {
    return { on: false };
  }
}

/** Reads the saved setting once; later calls wait for that read, or read again when it failed. */
export function loadHomeAssistant(): Promise<void> {
  loading ??= (async () => {
    let saved: ReturnType<typeof checked> = { on: false };
    let stored: string | undefined;
    try {
      saved = checked(await SecureStore.getItemAsync(SETTINGS));
      const raw = await SecureStore.getItemAsync(TOKEN);
      stored = raw ? checkHaToken(raw) : undefined;
    } catch {
      // Unreadable (now): as nothing saved, until it is asked for again.
      loading = undefined;
    }
    token = stored;
    publish({ url: saved.url, on: saved.on && !!stored, token: !!stored, background: saved.background });
  })();
  return loading;
}

export const homeAssistant = (): Readonly<HaSettings> => settings;
/** For the forward and the test only. */
export const haToken = (): string | undefined => token;

export function subscribeHomeAssistant(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useHomeAssistant(): Readonly<HaSettings> {
  return useSyncExternalStore(subscribeHomeAssistant, homeAssistant);
}

const writeSettings = (url: string | undefined, on: boolean, background = settings.background) =>
  SecureStore.setItemAsync(SETTINGS, JSON.stringify({ url, on: on || undefined, background }), storeOptions());

/** Keeps `url` and, when one is given, a new token. Throws HaError for either (nothing kept),
 * or what storage threw. */
export async function saveHomeAssistant(url: string, newToken?: string): Promise<void> {
  await loadHomeAssistant();
  const address = checkHaUrl(url);
  const next = newToken ? checkHaToken(newToken) : undefined;
  if (next) await SecureStore.setItemAsync(TOKEN, next, storeOptions());
  if (next) token = next;
  await writeSettings(address, settings.on);
  publish({ ...settings, url: address, token: !!token });
}

/** On only with an address and a token saved; false when it stays off. */
export async function setHomeAssistantOn(on: boolean): Promise<boolean> {
  await loadHomeAssistant();
  const allowed = on && !!settings.url && !!token;
  await writeSettings(settings.url, allowed);
  publish({ ...settings, on: allowed, token: !!token });
  return allowed === on;
}

/** Whether sending goes on while the app is not in front. */
export async function setHomeAssistantBackground(on: boolean): Promise<void> {
  await loadHomeAssistant();
  const background = on || undefined;
  await writeSettings(settings.url, settings.on, background ?? false);
  publish({ ...settings, background });
}

/** Deletes the token; sending stops. */
export async function removeHomeAssistantToken(): Promise<void> {
  await loadHomeAssistant();
  await SecureStore.deleteItemAsync(TOKEN);
  token = undefined;
  await writeSettings(settings.url, false);
  publish({ ...settings, on: false, token: false });
}

/** A fresh install on iOS, where the Keychain outlives the app: nothing of a previous one. */
export async function clearHomeAssistant(): Promise<void> {
  await SecureStore.deleteItemAsync(TOKEN);
  await SecureStore.deleteItemAsync(SETTINGS);
  token = undefined;
  if (settings.ready) publish({ on: false, token: false });
}
