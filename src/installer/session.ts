// SPDX-License-Identifier: MPL-2.0
/**
 * The installer session for the whole app: one at a time, kept while the user
 * moves between screens. Events from the native core are reduced into one
 * state (state.ts) that the installer screen reads.
 */
import { useSyncExternalStore } from 'react';
import { Platform } from 'react-native';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { CarInstall, installerAvailable, type ConnectSettings, type InstallTool } from '../../modules/car-install';
import { releaseCarNetwork } from '../car/operations';
import { t } from '../i18n';
import { EVO } from '../protocol/platform';
import { installNetworkPolicy } from './networkPolicy';
import { packageFile, type LibraryEntry } from '../store/library';
import { installRelease, type InstallRelease } from './release';
import {
  addLine, connectError, initialState, outcome, reduce, started, working, type InstallerState,
} from './state';

const KEEP_AWAKE = 'nbt-installer';
const CODES = ['no-wifi', 'no-address', 'invalid', 'busy'];
const startedAt = Date.now();
const now = () => (Date.now() - startedAt) / 1000;

let state: InstallerState | undefined;
let subscribed = false;
let pendingInstall: { file: string | null } | undefined;
const listeners = new Set<() => void>();

function current(): InstallerState {
  state ??= initialState();
  return state;
}

function set(next: InstallerState): void {
  state = next;
  listeners.forEach(l => l());
}

function subscribe(): void {
  if (subscribed || !installerAvailable) return;
  subscribed = true;
  CarInstall.addListener('onEvent', event => {
    const reduced = reduce(current(), event, now(), Platform.OS === 'ios');
    if (!reduced) return;
    if (event.type === 'toolFinished' && pendingInstall !== undefined) {
      const next = pendingInstall;
      pendingInstall = undefined;
      if (event.ok) {
        // Keep spinner active and suppress FinishStep flash while waiting for actionsFacade.finally() to clear busy.
        set({ ...reduced, busy: true, restart: false });
        setTimeout(() => {
          if (!current().connected || !current().target) {
            set({ ...current(), busy: false });
            return;
          }
          install(next.file);
        }, 0);
        return;
      }
      set(reduced);
      return;
    }
    set(reduced);
    // The screen stays on while a session runs: Android would end it otherwise.
    if (event.type === 'finished') {
      pendingInstall = undefined;
      deactivateKeepAwake(KEEP_AWAKE);
    }
  });
}

export function useInstaller(): InstallerState {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, current);
}

const NOTHING_BUILT_IN = { available: false, version: '', sequence: 0, message: '', testApp: false,
  controllerExample: '', files: false, installerVersion: '' };

/** The release built into this app; none where the installer is missing (iOS for now). */
export function bundled() {
  return installerAvailable ? CarInstall.bundled() : NOTHING_BUILT_IN;
}

/** The head unit the installer connected to this session, when the core named it (bug reports). */
export function installerUnit(): string | undefined {
  return state?.platform;
}

/** Whether the loaded installer program installs on a head unit (none named: NBT Evo); programs
 * before the original NBT's name none and take NBT Evo only. */
export function installerTakes(platform: string | undefined): boolean {
  if (!platform || platform === EVO) return true;
  return installerAvailable && (CarInstall.platforms?.() ?? []).includes(platform);
}

/** The release Install and Update send to a head unit: the library's, or a kit build's built-in one. */
export function chosenRelease(library: LibraryEntry[], platform?: string): InstallRelease {
  if (!installerAvailable) return { available: false, version: '', sequence: 0, file: null };
  return installRelease(bundled(), library, file => {
    try {
      return CarInstall.release(file);
    } catch {
      return { available: false, version: '', sequence: 0 };
    }
  }, entry => packageFile(entry.sha256).uri, platform);
}

export function defaults() {
  return installerAvailable ? CarInstall.defaults() : { host: '', port: 0, user: '', password: '' };
}

export async function connect(settings: ConnectSettings): Promise<void> {
  if (!installerAvailable) return;
  subscribe();
  if (current().running) return;
  pendingInstall = undefined;
  // The car's own Wi-Fi (App Manager's) must not be taken for the adapter's.
  releaseCarNetwork();
  set(started(addLine(current(), t('common.connecting'), now())));
  await activateKeepAwakeAsync(KEEP_AWAKE);
  try {
    const result = await CarInstall.connect({ ...settings, ...installNetworkPolicy });
    const where = result.cable ? 'installer.addressesCable' : 'installer.addresses';
    set(addLine(current(), t(where, { addresses: result.addresses.join(', ') }), now(), true));
    if (!result.mobileData) {
      set(outcome(current(), t('installer.mobileDataOff'), now()));
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : '';
    const code = CODES.find(c => text.trim().endsWith(c)) ?? '';
    set({ ...outcome(current(), connectError(code, current().cableNeedsTethering, Platform.OS === 'ios'), now()), running: false });
    deactivateKeepAwake(KEEP_AWAKE);
  }
}

/** The user's answer to "SSH did not answer; enable it?". */
export function answerActivation(approve: boolean): void {
  if (!installerAvailable) return;
  CarInstall.confirmActivation(approve);
  set({ ...current(), ask: undefined });
}

function send(start: () => boolean): void {
  let begun = false;
  try {
    begun = start();
  } catch {
    // A file the module refuses to read: nothing was sent.
  }
  set(begun ? working(current()) : { ...outcome(current(), t('installer.couldNotStart'), now()), busy: false });
}

/** Removes validated third-party items, then launches install on clean success. */
export function cleanAndInstall(ids: string[], file: string | null): void {
  if (!installerAvailable || ids.length === 0) return;
  subscribe();
  pendingInstall = { file };
  let begun = false;
  try {
    begun = CarInstall.tool('cleanThirdParty', ids.join('\n'));
  } catch {
    begun = false;
  }
  if (!begun) {
    pendingInstall = undefined;
    set({ ...outcome(current(), t('installer.couldNotStart'), now()), busy: false });
    return;
  }
  set(working(current()));
}

/** `file`: the chosen release's (`chosenRelease`); a file refused now starts nothing. */
export function install(file: string | null): void {
  if (!installerAvailable) return;
  send(() => CarInstall.install(file));
}

export function update(file: string | null): void {
  if (!installerAvailable) return;
  send(() => CarInstall.update(file));
}

/** "Later" on the restart question. */
export function dismissRestart(): void {
  set({ ...current(), restart: false });
}

/** "Not now" on the display test's picture. */
export function dismissDisplay(): void {
  set({ ...current(), display: undefined });
}

/** Shows the restart question; the head unit restarts only from there. */
export function askRestart(): void {
  set({ ...current(), restart: true });
}

export function runTool(tool: InstallTool, text: string | null = null): void {
  if (!installerAvailable) return;
  if (CarInstall.tool(tool, text)) set(working(current(), tool === 'restartIdrive'));
}

/** Clears completed wizard outcomes when returning to setup from the Finish step. */
export function resetWizardOutcome(): void {
  const nowState = current();
  if (nowState.running) return;
  set({ ...nowState, lastOutcome: undefined, restarted: false, installedOk: false, result: undefined });
}

/** Clears install/update completion flags so the user can return to Step 4 tools while connected. */
export function clearInstalledOutcome(): void {
  set({ ...current(), lastOutcome: undefined, installedOk: false });
}

export function disconnect(): void {
  if (!installerAvailable) return;
  pendingInstall = undefined;
  CarInstall.disconnect();
}
