// SPDX-License-Identifier: MPL-2.0
/** What Google Play would install on this phone now (modules/play-update), asked of the Play Store
 * app on the phone when this app opens and each time it comes back to the front: a new store build
 * shows as soon as Play serves it, where the catalog holds one back (store/storeBuild.ts). Store
 * builds on Android only; nothing on iOS, in debug and kit builds, or in store builds before the
 * module. */
import { useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { checkPlayUpdate, type PlayAnswer } from '../../modules/play-update';
import { runningRuntime } from './appUpdate';

/** Coming back to the front asks again only after this long. */
export const PLAY_RECHECK_MS = 60_000;

let answer: PlayAnswer | undefined;
let askedAt: number | undefined;
const listeners = new Set<() => void>();

/** Asks Google Play; an answer it cannot give keeps the last one. */
export async function askPlay(): Promise<void> {
  if (Platform.OS !== 'android' || !runningRuntime()) return;
  askedAt = Date.now();
  const next = await checkPlayUpdate();
  if (!next || (next.state === answer?.state && next.build === answer.build)) return;
  answer = next;
  listeners.forEach(listener => listener());
}

/** Asks now, and each time the app comes back to the front. Returns what stops it. */
export function followPlayUpdates(): () => void {
  const ask = () => {
    if (askedAt === undefined || Date.now() - askedAt >= PLAY_RECHECK_MS) void askPlay();
  };
  ask();
  const listening = AppState.addEventListener('change', now => { if (now === 'active') ask(); });
  return () => listening.remove();
}

export const playAnswer = (): PlayAnswer | undefined => answer;

export function usePlayAnswer(): PlayAnswer | undefined {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => answer);
}
