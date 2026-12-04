// SPDX-License-Identifier: MPL-2.0
/** Only native-verified source is evaluated. Cached code is reverified on every load. */
import { File, Paths } from 'expo-file-system';
import { useSyncExternalStore } from 'react';
import { CarInstallHost, downloadableInstaller } from '../../../modules/car-install';
import { activateActions, beginInstallerPreparation } from '../../../modules/car-install/actions';
import type { CorePackage, Program } from '../../../modules/car-install/host';
import { chooseCore, type InstallerCore } from './catalog';
export type CoreState = 'loading' | 'ready' | 'failed';
let state: CoreState = downloadableInstaller ? 'loading' : 'ready';
let pending: Promise<void> | undefined;
let loaded: number | undefined;
let revision = 0;
let wanted: { entries: InstallerCore[]; betas: boolean } = { entries: [], betas: false };
const listeners = new Set<() => void>();
function put(next: CoreState): void { state = next; listeners.forEach(l => l()); }
export function useInstallerCore(): CoreState {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => state);
}
function evaluate(checked: CorePackage): Program {
  // Signature, bounded manifest, payload digest and host compatibility were checked natively.
  // This executes trusted code in the app runtime; it is not a JS sandbox.
  const program = new Function(checked.source)() as Program;
  if (program?.host !== 1 || typeof program.create !== 'function') throw new Error('core');
  const actions = program.create(CarInstallHost!, () => {});
  if (['connected', 'install', 'update', 'tool'].some(k => typeof actions?.[k as keyof typeof actions] !== 'function')) throw new Error('core');
  return program;
}
async function load(entries: InstallerCore[], betas: boolean): Promise<void> {
  const host = CarInstallHost;
  if (!host || !downloadableInstaller) return;
  const release = beginInstallerPreparation();
  if (!release) return;
  try { await loadIdle(entries, betas); } finally { release(); }
}
async function loadIdle(entries: InstallerCore[], betas: boolean): Promise<void> {
  const host = CarInstallHost!;
  let cached: CorePackage | undefined;
  try { cached = await host.corePackage(null); } catch { /* No accepted core yet. */ }
  const next = chooseCore(entries, betas, 1, cached?.sequence ?? 0);
  if (loaded !== undefined && (!next || next.sequence <= loaded)) { put('ready'); return; }
  put('loading');
  if (next && (!cached || next.sequence > cached.sequence)) {
    const target = new File(Paths.document, 'installer-core.part');
    try {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 60_000);
      try {
        await File.downloadFileAsync(next.url, target, { idempotent: true, signal: abort.signal,
          onProgress: ({ bytesWritten }) => { if (bytesWritten > next.size) abort.abort(); } });
      } finally { clearTimeout(timer); }
      if (target.size !== next.size) throw new Error('core');
      const checked = await host.corePackage(target.uri);
      if (checked.version !== next.version || checked.sequence !== next.sequence || checked.host !== next.host || checked.sha256 !== next.sha256) throw new Error('core');
      const program = evaluate(checked);
      await host.acceptCore(target.uri, checked.sha256);
      activateActions(program, checked.version);
      loaded = checked.sequence;
      put('ready');
      return;
    } catch { /* A failed download/load keeps the accepted core usable offline. */ }
    finally { if (target.exists) target.delete(); }
  }
  if (cached) {
    try { activateActions(evaluate(cached), cached.version); loaded = cached.sequence; put('ready'); return; }
    catch { /* The accepted core cannot be loaded by this runtime. */ }
  }
  put('failed');
}
export function prepareInstallerCore(entries: InstallerCore[] = [], betas = false): Promise<void> {
  if (!downloadableInstaller) return Promise.resolve();
  wanted = { entries, betas };
  revision++;
  if (!pending) pending = (async () => {
    let seen: number;
    do { seen = revision; await load(wanted.entries, wanted.betas); } while (seen !== revision);
  })().catch(() => put('failed')).finally(() => { pending = undefined; });
  return pending;
}
