// SPDX-License-Identifier: MPL-2.0
import { requireNativeModule, type EventSubscription } from 'expo-modules-core';

export type NativeLinkRequest = {
  host: string;
  method: string;
  route: string;
  headers: Record<string, string>;
  text?: string;
  fileUri?: string;
  size?: number;
  progressId?: string;
  /** A log route: a 200 reply is saved to `<cache>/car-logs/<saveAs>.log`. */
  saveAs?: string;
};

export type NativeSavedReply = { uri: string; size: number; tail: string };

type CarLinkNative = {
  /** Joins the car's Wi-Fi, or uses the one another app already joined (wireless phone
   * projection, on either of the car's networks). Resolves to the car's address on that
   * network's link, '' when Android does not tell. */
  join(ssid: string, passphrase: string): Promise<string>;
  /** Android: the car's address on the network another app joined, null without one. Never
   * joins by itself (absent: builds before the forward in the background). */
  joinShared?(): Promise<string | null>;
  /** Android, from the build that brings it (absent before, and on iOS): the service that keeps
   * the Home Assistant forward going while the app is not in front. `forwardAllowed`: its
   * notification can be shown. `startForward` is false unless the app is on screen. */
  forwardAllowed?(): boolean;
  startForward?(title: string, text: string, stop: string): boolean;
  showForward?(text: string): void;
  stopForward?(): void;
  release(): void;
  usbAvailable?(): boolean;
  /** Reads files of any size for the car (absent: builds whose reader stops at 64 MiB). */
  filesAnySize?(): boolean;
  /** Android: a car's NBT Manager is on the cable now (absent on iOS). */
  usbAttached?(): boolean;
  openUsb?(target: string | null): Promise<string>;
  closeUsb?(): void;
  setDeskIp(ip: string | null): void;
  randomHex(bytes: number): string;
  /** The app as installed (an update between store builds leaves both as they were). */
  appVersion(): { name: string; code: number };
  /** Stops the upload of a request in flight (its progress id): it fails with `stopped`. */
  cancel(progressId: string): void;
  /** iOS only: marks an existing file or folder inside app storage as excluded from backups. */
  excludeFromBackup?(uri: string): void;
  readRange?(uri: string, offset: number, length: number): Promise<string>;
  inspect(uri: string, headSize: number): Promise<{ size: number; sha256: string; head: string }>;
  request(request: NativeLinkRequest): Promise<{
    status: number; nonce: string | null; body: string; saved?: NativeSavedReply | null;
  }>;
  addListener(event: 'onProgress', listener: (e: { id: string; sent: number; total: number }) => void): EventSubscription;
  /** The car's network: given to this app, dropped by Android, or released by the app. */
  addListener(event: 'onNetwork', listener: (e: { state: 'connected' | 'lost' | 'released' }) => void): EventSubscription;
  /** Android: the forward's service ended without the app asking (Stop on its notification). */
  addListener(event: 'onForwardEnd', listener: () => void): EventSubscription;
  /** Android: the car's accessory plugged in or out. */
  addListener(event: 'onUsb', listener: (e: { attached: boolean }) => void): EventSubscription;
};

/** The car's Wi-Fi and its allow-listed requests. Errors carry a fixed code in `message`. */
export const CarLink = requireNativeModule<CarLinkNative>('CarLink');
