// SPDX-License-Identifier: MPL-2.0
import {
  ACTIVATE_DX, COMMIT_DX, EDGE_WIDTH, FLICK_DX, FLICK_VX,
  edgeSwipeOffset, shouldCaptureEdgeSwipe, shouldCommitEdgeSwipe,
} from '../src/ui/edgeSwipe';

describe('edgeSwipe geometry', () => {
  it('captures only single-finger horizontal drags starting from the left edge when enabled', () => {
    expect(shouldCaptureEdgeSwipe(true, 0, ACTIVATE_DX, 0)).toBe(true);
    expect(shouldCaptureEdgeSwipe(true, EDGE_WIDTH, ACTIVATE_DX, 4)).toBe(true);
    expect(shouldCaptureEdgeSwipe(false, 10, 30, 0)).toBe(false);
    expect(shouldCaptureEdgeSwipe(true, EDGE_WIDTH + 1, 30, 0)).toBe(false);
    expect(shouldCaptureEdgeSwipe(true, -1, 30, 0)).toBe(false);
    expect(shouldCaptureEdgeSwipe(true, 10, ACTIVATE_DX - 1, 0)).toBe(false);
    // Vertical scrolling must win over horizontal jitter.
    expect(shouldCaptureEdgeSwipe(true, 10, 20, 20)).toBe(false);
    expect(shouldCaptureEdgeSwipe(true, 10, 20, -14)).toBe(false);
    expect(shouldCaptureEdgeSwipe(true, 10, 20, 0, 2)).toBe(false);
  });

  it('commits on sufficient distance or a fast flick past the minimum drag', () => {
    expect(shouldCommitEdgeSwipe(COMMIT_DX, 0)).toBe(true);
    expect(shouldCommitEdgeSwipe(COMMIT_DX - 1, 0.1)).toBe(false);
    expect(shouldCommitEdgeSwipe(FLICK_DX, FLICK_VX)).toBe(true);
    expect(shouldCommitEdgeSwipe(FLICK_DX - 1, 1.5)).toBe(false);
    expect(shouldCommitEdgeSwipe(FLICK_DX, FLICK_VX - 0.05)).toBe(false);
  });

  it('clamps drag offset at zero and suppresses translation under reduced motion', () => {
    expect(edgeSwipeOffset(40, false)).toBe(40);
    expect(edgeSwipeOffset(-12, false)).toBe(0);
    expect(edgeSwipeOffset(40, true)).toBe(0);
  });
});
