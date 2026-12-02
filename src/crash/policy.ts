// SPDX-License-Identifier: MPL-2.0
/** Revocation is synchronous; old work stays revoked after a later enable. */
import { preferences } from '../store/preferences';

export const CRASH_NOTICE_REVISION = 1;
let generation = 0;
let noticePending = false;
const active = new Set<AbortController>();

export function noticeShown(): boolean {
  return !noticePending && (preferences().crashNotice ?? 0) >= CRASH_NOTICE_REVISION;
}

export function setNoticePending(pending: boolean): void { noticePending = pending; }

export function crashReportsEnabled(): boolean {
  return preferences().crashReports !== false;
}

export function collectionPermit(): () => boolean {
  const captured = generation;
  return () => captured === generation && crashReportsEnabled() && noticeShown();
}

export function revokeCrashWork(): void {
  generation++;
  active.forEach(controller => controller.abort());
}

export function trackUpload(controller: AbortController): () => void {
  active.add(controller);
  return () => { active.delete(controller); };
}
