// SPDX-License-Identifier: MPL-2.0
import { actionsFacade } from './actions';
import type { ActionHost } from './host';
import { requireOptionalNativeModule, type EventSubscription } from 'expo-modules-core';

/** What the installer core reports, one event at a time (see `src/installer/state.ts`). */
export type InstallerEvent =
  | { type: 'message'; text: string }
  | { type: 'detail'; text: string }
  | { type: 'confirmActivation'; host: string; hint: string | null }
  | { type: 'phase'; index: number; count: number; label: string; bytes: number }
  | { type: 'connected' }
  /** `platform`: the head unit (src/protocol/platform.ts), from cores that read it; absent: NBT Evo. */
  | { type: 'target'; ok: boolean; platform?: string }
  | { type: 'progress'; sent: number; total: number }
  | { type: 'installFinished'; ok: boolean }
  | { type: 'updateFinished'; ok: boolean }
  | { type: 'restartNeeded' }
  | { type: 'coding' } & Coding
  | { type: 'thirdParty' } & ThirdPartyStatus
  /** The original NBT's display test, from installer programs (src/installer/DisplayPanel.tsx):
   * `picture`: offer the test picture; `seen`: ask what the car screen showed. */
  | { type: 'display'; next: 'picture' | 'seen' }
  /** The original NBT's car screen setting, after Connect and each screen tool (src/installer/CarScreen.tsx);
   * `text` and `reason` are English, for the log. */
  | { type: 'carScreen'; state: 'on' | 'off' | 'trying' | 'failed'; version?: string; reason?: string; text: string }
  | { type: 'toolFinished'; ok: boolean; text: string }
  | { type: 'log'; kind: LogKind; uri: string | null; size: number }
  | { type: 'finished'; text: string };

/** The head unit's coding for apps, after Connect and each coding change: `known` false when it
 * could not be read; `codable` offers Code for apps, `restorable` Restore coding (while coding
 * writes are on); `changed`: the installer coded this head unit before (cores before it was
 * sent said so with `restorable`); `dismissible`: the core's `codingChecked` tool removes that
 * note (absent from cores before it). */
export type Coding = { known: boolean; coded: boolean; codable: boolean; restorable: boolean; changed?: boolean;
  dismissible?: boolean };

/** Third-party iDrive plugin or companion install detected on the head unit. */
export type ThirdPartyItem = {
  id: string;
  kind: 'plugin' | 'companion';
  name: string;
  location: 'ro' | 'var' | 'data';
  paths: string[];
  connectorIds: number[];
  focusIds: number[];
  idConflict: boolean;
  runtimeConflict: boolean;
  removable: boolean;
  needsRestart: boolean;
  needsRemount: boolean;
  stopAgent: boolean;
};

export type ThirdPartyStatus = { known: boolean; items: ThirdPartyItem[] };

/** The manager's debug log, the head unit's system log, or "Collect everything". */
export type LogKind = 'debug' | 'system' | 'collection';

export type InstallTool =
  | 'logOn' | 'logOff' | 'fetchLog' | 'fetchSystemLog' | 'collectAll' | 'provisionTestApp'
  | 'writeConfig' | 'removeConfig' | 'removeAll' | 'restartIdrive' | 'shimOn' | 'shimOff'
  | 'codeForApps' | 'restoreCoding' | 'codingChecked' | 'removeThirdParty' | 'cleanThirdParty'
  /** The original NBT only: whether NBT Manager can draw on its screen (lines in the log), the
   * test picture after it, and what the driver saw of it (text `yes`, `red` or `no`). */
  | 'displayTest' | 'displayPicture' | 'displaySeen'
  /** The original NBT only: read or switch whether NBT Manager uses the car screen (from its next start). */
  | 'screenStatus' | 'screenOn' | 'screenOff' | 'screenRetry';

export type ConnectSettings = { host: string; port: number; user: string; password: string; gateway: string | null };

export type InstallNetworkPolicy = {
  networkOrder: readonly ('tethered' | 'ethernet' | 'interface' | 'wifi')[];
  ethernetInterfacePrefixes: readonly string[];
};

export type CarInstallNative = {
  /** The manager release built into this app (kit builds; the store app has none), `files`: the
   * core has the manager's key, so `release` can accept a downloaded one, and the release formats
   * it reads (`NBTRLS<n>`; absent from builds before NBTRLS4: up to NBTRLS3). */
  bundled(): { available: boolean; version: string; sequence: number; message: string; testApp: boolean;
    controllerExample: string; files: boolean; formats?: string[]; installerVersion?: string; platform?: string };
  /** A manager release in a file of the app's storage: `available` when the core's key verifies
   * it and it is not older than a built-in one; `platform`: the head unit it is for (cores from
   * the original NBT's on; empty without a release). */
  release(uri: string): { available: boolean; version: string; sequence: number; platform?: string };
  defaults(): Omit<ConnectSettings, 'gateway'>;
  /** Holds the car's network (a USB Ethernet adapter's cable when one is up, the phone's Ethernet
   * sharing on that cable, else the Wi-Fi the phone is on) and mobile data, then connects in the
   * background. `cable`: either wired case. */
  connect(settings: ConnectSettings & Partial<InstallNetworkPolicy>):
    Promise<{ addresses: string[]; mobileData: boolean; cable: boolean }>;
  confirmActivation(approve: boolean): void;
  /** `uri`: the file `release` accepted, or null for the built-in release. */
  install(uri: string | null): boolean;
  update(uri: string | null): boolean;
  tool(name: InstallTool, text: string | null): boolean;
  disconnect(): void;
  addListener(event: 'onEvent', listener: (event: InstallerEvent) => void): EventSubscription;
  /** The head units the loaded installer program installs on; undefined: NBT Evo only (programs
   * before the original NBT's, and the native core of builds without downloaded programs). */
  platforms?(): string[] | undefined;
};

/** Installs NBT Manager on a car via the Rust installer core (Android and iOS). Errors carry a fixed code in `message`. */
const native = requireOptionalNativeModule<ActionHost>('CarInstall');
/** Available when the Android or iOS native module is linked. */
export const installerAvailable = native !== null;
/** Use only when `installerAvailable`: the installer's screens and rows are hidden otherwise. */
export const CarInstallHost = native;
export const downloadableInstaller = native?.actionHostVersion?.() === 1;
export const CarInstall = (downloadableInstaller && native ? actionsFacade(native) : native) as CarInstallNative;
