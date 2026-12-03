// SPDX-License-Identifier: MPL-2.0
/**
 * Guided installer wizard steps and pure state transitions.
 * Pure, so it can be unit-tested without React Native or a car.
 */
import type { InstallerState } from './state';

export type WizardStep = 'prepare' | 'method' | 'connect' | 'install' | 'finish';
export type ConnectionMethod = 'wifi' | 'cable';

export const WIZARD_STEPS: readonly WizardStep[] = ['prepare', 'method', 'connect', 'install', 'finish'];

/** Zero-based position of `step` in the wizard progress track. */
export function stepIndex(step: WizardStep): number {
  return WIZARD_STEPS.indexOf(step);
}

/**
 * Active step shown to the user given the manually navigated `step` and the live
 * native `state`. Keeps busy/connected/restart/completed session states synchronized.
 */
export function effectiveStep(step: WizardStep, state: InstallerState): WizardStep {
  if (state.busy) return state.restarting ? 'finish' : 'install';
  if (state.connected && state.target) {
    if (state.restart || state.installedOk || step === 'finish') return 'finish';
    return 'install';
  }
  if (state.running) return 'connect';
  if (state.restarted || (state.installedOk && step === 'finish')) return 'finish';
  if (step === 'install' || step === 'finish') return 'connect';
  return step;
}

/**
 * Step that hardware Back returns to, or `undefined` when Back should leave the
 * installer screen altogether.
 */
export function previousStep(step: WizardStep, state: InstallerState): WizardStep | undefined {
  const active = effectiveStep(step, state);
  if (active === 'method') return 'prepare';
  if (active === 'connect' && !state.running) return 'method';
  if (active === 'finish' && state.connected && state.target && !state.busy && !state.restart) return 'install';
  return undefined;
}
