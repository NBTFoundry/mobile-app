// SPDX-License-Identifier: MPL-2.0
/**
 * The installer screen's state, built from the installer core's events. The
 * core's messages go to the log only; the screen shows `result`, a short
 * outcome written here. Pure, so it is tested without a phone.
 */
import type { Coding, InstallerEvent, LogKind, ThirdPartyItem, ThirdPartyStatus } from '../../modules/car-install';
import { t, type Key } from '../i18n';
import { ORIGINAL_NBT, PLATFORM_ID } from '../protocol/platform';

export type LogLine = { at: number; detail: boolean; text: string };
export type FetchedLog = { kind: LogKind; uri: string; size: number };
export type InstallerOutcome = { kind: 'install' | 'update' | 'tool'; ok: boolean };

const LOG_KEYS: Record<LogKind, Key> = {
  collection: 'installer.logCollection', system: 'installer.logSystem', debug: 'installer.logDebug',
};

/** What a kind is called on the screen; undefined for one this app does not know. */
export function logName(kind: LogKind): string | undefined {
  const key = LOG_KEYS[kind];
  return key ? t(key) : undefined;
}

export type InstallerState = {
  /** A session exists: connecting, waiting for an answer or connected. */
  running: boolean;
  connected: boolean;
  /** The head unit answered as QNX: Install, Update and the tools are offered. */
  target: boolean;
  /** The head unit the core read (src/protocol/platform.ts); absent: NBT Evo, or a core before it. */
  platform?: string;
  /** An install, update or tool runs. */
  busy: boolean;
  /** An Ethernet adapter was seen with no IPv4 address and Android reported no tethering. */
  cableNeedsTethering: boolean;
  /** The car network chosen for this attempt is Wi-Fi (an adapter), not the cable. */
  carWifi?: boolean;
  /** Count from "Android reports N shared Ethernet interface(s)." when available (API 36+). */
  sharedInterfaces?: number;
  /** SSH did not answer: enabling it waits for the user. */
  ask?: { host: string; hint: string | null };
  /** The last outcome, in plain words, for the screen. */
  result?: string;
  /** The head unit has to restart to load the new plugin or apply coding: offer it once nothing runs. */
  restart: boolean;
  /** The head unit's coding for apps, once read. */
  coding?: Coding;
  /** Other iDrive plugins or companion installs detected on Connect/removal. */
  thirdParty?: ThirdPartyStatus;
  phase?: { index: number; count: number; label: string };
  progress: { sent: number; total: number };
  log: LogLine[];
  fetched: FetchedLog[];
  /** The core's coding hint after Connect (coding unread, iDrive has not loaded the plugin): shown
   * on the original NBT (OriginalNbt.tsx), where the coding is never read. */
  codingHint?: boolean;
  /** The original NBT's car screen setting, once read; `version` is the manager that tries or failed. */
  carScreen?: CarScreen;
  /** The display test's next question (original NBT): show the test picture, or what was seen. */
  display?: 'picture' | 'seen';
  /** Outcome of the most recent install, update, or tool run in this session. */
  lastOutcome?: InstallerOutcome;
  /** True while the restartIdrive tool is running. */
  restarting?: boolean;
  /** True once a head-unit restart completed or dropped SSH as expected. */
  restarted?: boolean;
  /** True once an install or update completed successfully in this session. */
  installedOk?: boolean;
};

const REPORTED_SHARED_RE = /^Android reports (\d+) shared Ethernet interface\(s\)\.$/;
const UNADDRESSED_IFACE_RE =
  /^(?:Interface fallback|Reported Ethernet sharing): \d+ active interface\(s\), ([1-9]\d*) matched, 0 usable IPv4 address\(es\)\.$/;

/**
 * The core's end when SSH was enabled yet nothing on the adapter's network answers.
 * On Wi-Fi this is a diagnostic adapter (MHD and the like): it relays the gateway's
 * diagnostic port only, so the head unit never appears on its network.
 */
const ENABLED_UNREACHABLE = 'Activation reported success, but SSH did not become reachable.';
/** The core's end when it knows the adapter as a diagnostic relay (sweep.rs `diagnostic_relay`). */
const DIAGNOSTIC_ADAPTER = 'This Wi-Fi adapter relays diagnostics only; the head unit cannot be reached through it.';

function isUnaddressedEthernet(text: string): boolean {
  return text === 'Managed Ethernet has no IPv4 address.' || UNADDRESSED_IFACE_RE.test(text);
}

/** Lines kept; older ones are dropped. */
export const LOG_LINES = 2000;

export const initialState = (lines: string[] = []): InstallerState => ({
  running: false, connected: false, target: false, busy: false, cableNeedsTethering: false, restart: false,
  progress: { sent: 0, total: 0 },
  log: lines.map(text => ({ at: 0, detail: false, text })),
  fetched: [],
});

export function addLine(state: InstallerState, text: string, at: number, detail = false): InstallerState {
  return { ...state, log: [...state.log, { at, detail, text }].slice(-LOG_LINES) };
}

/** An outcome: shown on the screen and kept in the log. */
export const outcome = (state: InstallerState, text: string, at: number): InstallerState =>
  ({ ...addLine(state, text, at), result: text });

/** A connection was started; its events follow. */
export const started = (state: InstallerState): InstallerState =>
  ({ ...state, running: true, connected: false, target: false, platform: undefined, busy: false, cableNeedsTethering: false,
    carWifi: undefined, sharedInterfaces: undefined, ask: undefined, phase: undefined, result: undefined, restart: false,
    coding: undefined, thirdParty: undefined, lastOutcome: undefined, restarting: false, restarted: false, installedOk: false,
    display: undefined, carScreen: undefined, codingHint: false });

/** An install, update or tool was sent. */
export const working = (state: InstallerState, restarting = false): InstallerState =>
  ({ ...state, busy: true, phase: undefined, progress: { sent: 0, total: 0 }, result: undefined, restart: false,
    lastOutcome: undefined, restarting, display: undefined });

export type CarScreen = { state: 'on' | 'off' | 'trying' | 'failed'; version?: string };

const SCREEN_STATES = ['on', 'off', 'trying', 'failed'];

/** The car screen setting from a `carScreen` event, or undefined when a newer core sends more. */
export function carScreenOf(event: { state: unknown; version?: unknown }): CarScreen | undefined {
  if (typeof event.state !== 'string' || !SCREEN_STATES.includes(event.state)) return undefined;
  const state = event.state as CarScreen['state'];
  if (state === 'on' || state === 'off') return { state };
  const version = typeof event.version === 'string'
    ? [...event.version].filter(ch => !/[\u0000-\u001f\u007f-\u009f]/.test(ch)).slice(0, 48).join('').trim() : '';
  return version ? { state, version } : { state };
}

/** What an update that went through says: the original NBT's App Manager is under Multimedia. */
export const updatedKey = (platform: string | undefined): Key =>
  platform === ORIGINAL_NBT ? 'installer.updatedOriginal' : 'installer.updated';

export function reduce(state: InstallerState, event: InstallerEvent, at: number, ios = false): InstallerState {
  const line = (text: string, detail = false) => addLine(state, text, at, detail);
  const said = (text: string) => outcome(state, text, at);
  switch (event.type) {
    case 'message': {
      // The core's hint follows its unread coding (`coding`, known false); it names module HU_NBT.
      const hint = state.coding?.known === false && /\bHU_NBT\b/.test(event.text);
      return hint ? { ...line(event.text), codingHint: true } : line(event.text);
    }
    case 'detail': {
      const next = line(event.text, true);
      const reported = REPORTED_SHARED_RE.exec(event.text);
      if (reported) return { ...next, sharedInterfaces: Number(reported[1]) };
      if (isUnaddressedEthernet(event.text) && !state.sharedInterfaces) return { ...next, cableNeedsTethering: true };
      if (event.text === 'Selected car network: wifi.') return { ...next, carWifi: true };
      if (event.text.startsWith('Selected car network: ')) {
        return { ...next, cableNeedsTethering: false, carWifi: false };
      }
      return next;
    }
    case 'confirmActivation':
      return { ...state, ask: { host: event.host, hint: event.hint } };
    case 'phase':
      return { ...state, phase: { index: event.index, count: event.count, label: event.label },
        progress: { sent: 0, total: event.bytes } };
    case 'connected':
      return { ...said(t('installer.connected')), connected: true, cableNeedsTethering: false, ask: undefined };
    case 'target':
      return { ...state, target: event.ok, phase: undefined,
        platform: event.ok && typeof event.platform === 'string' && PLATFORM_ID.test(event.platform) ? event.platform : undefined };
    case 'progress':
      return { ...state, progress: { sent: event.sent, total: event.total } };
    case 'display':
      return { ...state, display: event.next === 'picture' || event.next === 'seen' ? event.next : undefined };
    case 'carScreen':
      return { ...state, carScreen: carScreenOf(event) };
    case 'installFinished':
      return { ...said(t(event.ok ? 'installer.installed' : 'installer.installFailed')),
        busy: false, phase: undefined, lastOutcome: { kind: 'install', ok: event.ok },
        installedOk: event.ok ? true : state.installedOk };
    case 'restartNeeded':
      return { ...state, restart: true };
    case 'coding':
      return { ...state, codingHint: false, coding: { known: event.known, coded: event.coded, codable: event.codable,
        restorable: event.restorable, changed: event.changed === true, dismissible: event.dismissible === true } };
    case 'thirdParty':
      return { ...state, thirdParty: { known: event.known, items: event.items } };
    case 'updateFinished':
      return { ...said(t(event.ok ? updatedKey(state.platform) : 'installer.updateFailed')), busy: false, phase: undefined,
        lastOutcome: { kind: 'update', ok: event.ok }, installedOk: event.ok ? true : state.installedOk };
    case 'toolFinished':
      return { ...outcome(line(event.text), t(event.ok ? 'installer.done' : 'installer.failed'), at),
        busy: false, phase: undefined, lastOutcome: { kind: 'tool', ok: event.ok },
        restarting: false, restarted: state.restarting && event.ok ? true : state.restarted };
    case 'log': {
      const what = logName(event.kind);
      if (!what) return said(t('installer.saveFileFailed'));
      if (!event.uri) return said(t('installer.saveLogFailed', { what }));
      return { ...said(t('installer.gotLog', { what })),
        fetched: [{ kind: event.kind, uri: event.uri, size: event.size }, ...state.fetched].slice(0, 10) };
    }
    case 'finished': {
      const message = state.connected
        ? t('installer.disconnected')
        : state.cableNeedsTethering
          ? t('installer.enableTethering')
          : event.text === DIAGNOSTIC_ADAPTER || (state.carWifi && event.text === ENABLED_UNREACHABLE)
            ? t('installer.adapterNoSsh')
            : t(ios ? 'installer.couldNotConnectIos' : 'installer.couldNotConnect');
      return { ...outcome(line(event.text), message, at),
        running: false, connected: false, target: false, busy: false, ask: undefined, phase: undefined,
        restart: false, coding: undefined, codingHint: false, thirdParty: undefined, carScreen: undefined, restarting: false, restarted: state.restarting ? true : state.restarted };
    }
  }
}

/** The overall bar: finished steps plus the current step's share, and its caption. */
export function overall(state: InstallerState): { value: number; text: string } | undefined {
  const { phase, progress } = state;
  if (!phase) return undefined;
  const share = progress.total > 0 ? Math.min(1, progress.sent / progress.total) : 0;
  return {
    value: Math.min(1, (phase.index + share) / Math.max(1, phase.count)),
    // The core's step names are English, as its log.
    text: t('installer.step', { index: phase.index + 1, count: phase.count, label: phase.label }),
  };
}

/** The log as shown and shared: detail only when asked for, newest line first if asked. */
export function logText(state: InstallerState, details: boolean, newestFirst = false): string {
  const lines = state.log.filter(l => details || !l.detail)
    .map(l => (details ? `[${l.at.toFixed(1).padStart(7)}s] ${l.text}` : l.text));
  return (newestFirst ? lines.reverse() : lines).join('\n');
}

/** Fixed native error codes as sentences. */
export function connectError(code: string, cableNeedsTethering = false, ios = false): string {
  switch (code) {
    case 'no-wifi':
      return t(cableNeedsTethering ? 'installer.enableTethering' : ios ? 'installer.noWifiIos' : 'installer.noWifi');
    case 'no-address':
      return t('installer.noAddress');
    case 'invalid':
      return t('installer.invalid');
    case 'busy':
      return t('installer.busy');
    default:
      return t('installer.couldNotStart');
  }
}

/** The controller settings' size limit (bench.rs CONFIG_MAX); the core checks the content. */
export const CONFIG_MAX = 1024;

/**
 * Selects every removable third-party plugin and companion install found on the
 * head unit so installing NBT Manager starts from a known clean stock state.
 */
export function cleanupCandidates(thirdParty?: ThirdPartyStatus): ThirdPartyItem[] {
  if (!thirdParty?.known) return [];
  return thirdParty.items.filter(item => item.removable);
}
