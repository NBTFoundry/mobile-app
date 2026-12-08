// SPDX-License-Identifier: MPL-2.0
import type { Activity } from '../store/activity';
import type { LottieName } from '../ui/Lottie';

/** The animation that says where an action is; joining the car by `cable`, the cable's. */
export function pictureOf(activity: Pick<Activity, 'phase' | 'stage'>, cable = false): LottieName {
  if (activity.phase === 'done') return 'done';
  if (activity.phase !== 'running') return 'failed';
  const stage = activity.stage ?? 'connect';
  return stage === 'connect' && cable ? 'cable' : stage;
}
