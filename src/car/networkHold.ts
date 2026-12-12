// SPDX-License-Identifier: MPL-2.0
/** How long the car's network is kept when nothing uses it.
 *
 * Android drops the car's network as soon as no request holds it, so the app holds it between
 * actions (decided 2026-11-14) and lets go after IDLE_RELEASE_MS without one. Switching to
 * another app (to save a log, say) keeps it BACKGROUND_RELEASE_MS (the user, 2026-11-17: the
 * immediate release on going to the background cut the link while saving logs). */
export const IDLE_RELEASE_MS = 5 * 60_000;
export const BACKGROUND_RELEASE_MS = 2 * 60_000;

/** Milliseconds until the network is let go, from when the app went to the background
 * (0 when it is in the foreground). */
export function releaseDelay(backgroundSince: number, now: number): number {
  if (!backgroundSince) return IDLE_RELEASE_MS;
  return Math.max(0, backgroundSince + BACKGROUND_RELEASE_MS - now);
}

/**
 * On Android over Wi-Fi, let go of this app's own Wi-Fi request once an install finishes
 * when Android Auto was installed/updated or is running on the car: a foreground
 * WifiNetworkSpecifier overrides Android Auto's foreground service until released.
 * When already sharing Android Auto's network, native release leaves its Wi-Fi intact.
 */
export function releaseAfterInstall(
  platform: string,
  connection: 'wifi' | 'usb' | undefined,
  desk: string | undefined,
  installedIds: readonly string[],
  carApps: readonly { id: string; running: boolean }[] | undefined,
): boolean {
  if (platform !== 'android' || connection === 'usb' || desk) return false;
  return installedIds.includes('android-auto')
    || !!carApps?.some(a => a.id === 'android-auto' && a.running);
}
