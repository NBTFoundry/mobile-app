// SPDX-License-Identifier: MPL-2.0
/** An install told as the car's own screen tells it (NBT Manager, PROTOCOL.md "Install
 * progress"): Receive, Unpack and Check for an update; no Check for a new application (nothing
 * older to restore); Receive and Install for NBT Manager itself. `/v1/status` names no step and
 * gives no percentage: the step is read from its state and the worker's fixed messages, which
 * are never shown. No React Native here: tests use it. */
import type { Status } from '../protocol/replies';
import type { ActivityPhase, ActivityStage, InstallPlace, InstallStep } from '../store/activity';

export type InstallKind = 'update' | 'new' | 'manager';

const STEPS: Record<InstallKind, readonly InstallStep[]> = {
  update: ['receive', 'unpack', 'check'],
  new: ['receive', 'unpack'],
  manager: ['receive', 'install'],
};

/** What the car does while `installing`: unpacking an update or a new application, checking the
 * health of what it unpacked, or `other` (stopping the application, restoring the one before, a
 * message this app does not know). */
export type CarWork = 'unpack-update' | 'unpack-new' | 'check' | 'other';

const WORK = new Map<string, CarWork>([
  ['Installing update', 'unpack-update'],
  ['Installing application', 'unpack-new'],
  ['Checking application health', 'check'],
]);

export const carWork = (status: Status): CarWork | undefined =>
  (status.state === 'installing' ? WORK.get(status.message) ?? 'other' : undefined);

/** Before anything is sent (joining the car, App Manager opening): every step to come. */
export const startPlace = (kind: InstallKind): InstallPlace => ({ steps: STEPS[kind], done: 0, active: false });

/** The package is on its way. */
export const sending = (place: InstallPlace): InstallPlace => ({ steps: place.steps, done: 0, active: true });

/** The place after a status reply. The car says what the package is when it installs it, which
 * corrects a list of the car's applications read too long ago. */
export function placeAfter(place: InstallPlace, status: Status): InstallPlace {
  const { steps } = place;
  const manager = steps.includes('install');
  switch (status.state) {
    case 'waiting':
      // Checked once it arrived, which still is its first step; then the driver's review.
      return status.message === 'Checking the package' ? sending(place) : { steps, done: 1, active: false };
    case 'verified':
      return { steps, done: 1, active: false };
    case 'installing': {
      const work = carWork(status);
      const own = manager ? steps
        : work === 'unpack-new' ? STEPS.new
          : work === 'unpack-update' || work === 'check' ? STEPS.update : steps;
      // `other` is the first step after the review, and never a step back from the check.
      const done = work === 'check' && !manager ? own.indexOf('check')
        : work === 'other' && place.active ? Math.min(Math.max(place.done, 1), own.length - 1) : 1;
      return { steps: own, done, active: true };
    }
    case 'installed':
      // NBT Manager's release is put in place after the car took it: that step runs until the
      // action ends.
      return manager ? { steps, done: steps.indexOf('install'), active: true } : { steps, done: steps.length, active: false };
    default:
      return place; // failed, declined, timed out: where it was
  }
}

/** The picture that goes with a place after the package was sent: the car working, or the
 * driver's review while no step runs. */
export const stageOf = (place: InstallPlace): ActivityStage =>
  (place.active || place.done >= place.steps.length ? 'working' : 'confirm');

export type StepState = 'pending' | 'active' | 'done' | 'failed';

/** Each step as the dialog draws it: a failure marks the step that was under way. */
export function timelineOf(place: InstallPlace, phase: ActivityPhase): { step: InstallStep; state: StepState }[] {
  return place.steps.map((step, index) => ({
    step,
    state: phase === 'done' || index < place.done ? 'done'
      : index > place.done || !place.active ? 'pending'
        : phase === 'running' ? 'active' : 'failed',
  }));
}
