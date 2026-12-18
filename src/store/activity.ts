// SPDX-License-Identifier: MPL-2.0
/** Actions in progress and their results, kept for this app session only. */
import { useSyncExternalStore } from 'react';

export type ActivityPhase = 'running' | 'done' | 'failed' | 'refused';
/** What a running action is at, for its picture: joining the car, sending or receiving,
 * waiting for the driver at the car's screen, or the car working. */
export type ActivityStage = 'connect' | 'transfer' | 'confirm' | 'working';

/** The steps of an install, by the names the car's own screen gives them. */
export type InstallStep = 'receive' | 'unpack' | 'install' | 'check';
/** Where an install is among its steps (car/installSteps.ts): `done` of them finished, and the
 * next one under way (`active`) or not begun (joining the car, the driver's review). */
export type InstallPlace = { steps: readonly InstallStep[]; done: number; active: boolean };

export type Activity = {
  id: number;
  carName: string;
  title: string;
  /** What is happening now, or the result. Plain display text from fixed messages. */
  detail: string;
  phase: ActivityPhase;
  /** `connect` when unset. */
  stage?: ActivityStage;
  progress?: number;
  /** A package being installed or updated; no other action has it. */
  install?: InstallPlace;
  digits?: string;
  startedAt: number;
};

let items: Activity[] = [];
let counter = 0;
const listeners = new Set<() => void>();

const emit = () => listeners.forEach(l => l());

export function startActivity(carName: string, title: string, detail: string): number {
  const id = ++counter;
  items = [{ id, carName, title, detail, phase: 'running' as const, startedAt: Date.now() }, ...items].slice(0, 30);
  emit();
  return id;
}

export function updateActivity(id: number, change: Partial<Omit<Activity, 'id'>>): void {
  items = items.map(a => (a.id === id ? { ...a, ...change } : a));
  emit();
}

export function useActivities(): Activity[] {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => items);
}

/** The actions of this session, newest first. */
export const activities = (): readonly Activity[] => items;

export const runningCount = (list: Activity[]) => list.filter(a => a.phase === 'running').length;
