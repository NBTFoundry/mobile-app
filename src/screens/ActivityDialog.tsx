// SPDX-License-Identifier: MPL-2.0
/** One action followed in a modal: a picture of what is happening (joining the car, sending,
 * waiting for the driver, the car working), its progress, then how it ended. A package being
 * installed also shows the car's own steps (InstallTimeline), with a moving bar for those the
 * car gives no measure of. */
import { StyleSheet, View } from 'react-native';
import { useConnection } from '../car/connection';
import { stopFollowing } from '../car/operations';
import { useActivities } from '../store/activity';
import { Body, Progress, useColors } from '../ui/kit';
import { Dialog } from '../ui/Dialog';
import { Lottie } from '../ui/Lottie';
import { Indeterminate } from '../ui/motion';
import { pictureOf } from './activityPicture';
import { InstallTimeline } from './InstallTimeline';
import { t } from '../i18n';

export { pictureOf };

/** Whether the car is reached by cable now (the joining picture follows it). */
export function useCable(): boolean {
  return useConnection().method === 'usb';
}

export function ActivityDialog({ id, note, hint, onClose }: {
  id: number;
  /** Shown under a finished action's result (what is left to do on the car). */
  note?: string;
  /** Shown while it runs (what to choose on the car). */
  hint?: string;
  onClose: () => void;
}) {
  const colors = useColors();
  const activity = useActivities().find(a => a.id === id);
  const cable = useCable();
  if (!activity) return null;
  const running = activity.phase === 'running';
  const picture = pictureOf(activity, cable);
  const measured = running && activity.progress !== undefined && activity.progress < 1;
  // While it runs, the button stops following it here; the car keeps its own state.
  const close = () => {
    if (running) stopFollowing(id);
    onClose();
  };
  return <Dialog title={activity.title} closeLabel={running ? t('activity.stopFollowing') : t('common.close')}
    onClose={close}>
    <View style={styles.picture}>
      {/* A new key for each picture: it starts from its first frame. */}
      <Lottie key={picture} name={picture} size={112} mark={activity.phase === 'refused' ? colors.warn : undefined} />
    </View>
    {activity.install ? <InstallTimeline place={activity.install} phase={activity.phase} /> : null}
    <Body>{activity.detail}</Body>
    {measured ? <>
      <Progress value={activity.progress!} />
      <Body muted>{`${Math.floor(activity.progress! * 100)}%`}</Body>
    </> : running && activity.install?.active ? <Indeterminate /> : null}
    {running && hint ? <Body muted>{hint}</Body> : null}
    {!running && activity.phase === 'done' && note ? <Body muted>{note}</Body> : null}
  </Dialog>;
}

const styles = StyleSheet.create({
  picture: { alignItems: 'center' },
});
