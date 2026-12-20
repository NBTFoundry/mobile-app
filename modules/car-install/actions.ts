// SPDX-License-Identifier: MPL-2.0
/** Adapts the downloaded action program to the existing installer screen interface. */
import type { CarInstallNative, InstallerEvent } from './index';
import type { ActionHost, Actions, Program } from './host';
let running = false;
let preparing = false;
/** One owner for preparation or a car session; the lease spans native awaits. */
export function beginInstallerPreparation(): (() => void) | undefined {
  if (running || preparing) return undefined;
  preparing = true;
  return () => { preparing = false; };
}
let setProgram: ((program: Program, version?: string) => void) | undefined;
export function activateActions(program: Program, version?: string): void { setProgram?.(program, version); }
export function actionsFacade(native: ActionHost): CarInstallNative {
  const listeners = new Set<(event: InstallerEvent) => void>();
  let actions: Actions | undefined;
  let program: Program | undefined;
  let version: string | undefined;
  let active = false;
  let busy = false;
  let generation = 0;
  const emit = (event: InstallerEvent) => listeners.forEach(l => l(event));
  setProgram = (next, nextVersion) => { program = next; version = nextVersion; };
  native.addListener('onEvent', event => {
    if (event.type === 'finished') { active = false; running = false; generation++; busy = false; }
    if (event.type === 'target' && event.ok && actions) {
      const token = generation;
      busy = true;
      void actions.connected(event.platform ?? undefined).finally(() => {
        if (token === generation) { busy = false; emit(event); }
      });
    } else emit(event);
  });
  const launch = (run: (current: Actions) => Promise<void>): boolean => {
    if (!active || busy || !actions) return false;
    busy = true;
    const token = generation;
    const current = actions;
    void Promise.resolve().then(() => run(current)).finally(() => { if (generation === token) busy = false; });
    return true;
  };
  return {
    bundled: () => { const built = native.bundled(); return { ...built, installerVersion: version ?? built.installerVersion }; }, release: uri => native.release(uri), defaults: () => native.defaults(),
    platforms: () => (Array.isArray(program?.platforms) ? program.platforms.filter(p => typeof p === 'string') : undefined),
    async connect(settings) {
      if (preparing) throw new Error('busy');
      if (!program || active) throw new Error('core');
      active = true;
      running = true;
      const token = ++generation;
      try {
        const current = () => token === generation && active;
        const check = () => { if (!current()) throw new Error('closed'); };
        actions = program.create({
          execute: (...args) => { check(); return native.execute(...args); },
          prepareRelease: uri => { check(); return native.prepareRelease(uri); },
          // Handles remain safe to close after disconnect; native code rejects a stale handle.
          releasePrepared: handle => native.releasePrepared(handle),
          nonce: () => native.nonce(), parseCoding: (...args) => native.parseCoding(...args),
          codingScript: (...args) => native.codingScript(...args), testApp: () => native.testApp(),
          thirdPartyEvents: true,
          saveLog: (...args) => { check(); return native.saveLog(...args); },
          disconnect: () => { if (current()) native.disconnect(); },
        }, event => { if (current()) emit(event); });
        return await native.connect(settings);
      } catch (error) { active = false; running = false; throw error; }
    },
    confirmActivation: approve => native.confirmActivation(approve),
    disconnect: () => native.disconnect(),
    install: uri => launch(a => a.install(uri)), update: uri => launch(a => a.update(uri)),
    tool: (name, text) => launch(a => a.tool(name, text)),
    addListener(_event, listener) { listeners.add(listener); return { remove() { listeners.delete(listener); } }; },
  };
}
