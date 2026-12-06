// SPDX-License-Identifier: MPL-2.0
/** Pure geometry helpers for left-edge swipe-back navigation. */
export const EDGE_WIDTH = 28;
export const ACTIVATE_DX = 12;
export const COMMIT_DX = 72;
export const FLICK_DX = 32;
export const FLICK_VX = 0.45;

/** True when a single-finger drag from the left screen edge should take over horizontally. */
export function shouldCaptureEdgeSwipe(enabled: boolean, startX: number, dx: number, dy: number, touches = 1): boolean {
  return enabled && touches === 1 && startX >= 0 && startX <= EDGE_WIDTH && dx >= ACTIVATE_DX && dx > Math.abs(dy) * 1.5;
}

/** True when the drag went far enough or fast enough to navigate back on release. */
export function shouldCommitEdgeSwipe(dx: number, vx: number): boolean {
  return dx >= COMMIT_DX || (dx >= FLICK_DX && vx >= FLICK_VX);
}

/** Horizontal translation while dragging; stays still when reduced motion is enabled. */
export function edgeSwipeOffset(dx: number, reducedMotion: boolean): number {
  return reducedMotion ? 0 : Math.max(0, dx);
}
