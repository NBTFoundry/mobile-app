// SPDX-License-Identifier: MPL-2.0
/** Android's side of the forward in the background (haBackground.ts): the native service and its
 * notification, a headless task that keeps JavaScript's timers going while the app is not in
 * front, and the car's link. On iOS and on a build without the service there is none, and the
 * forward stays with the app on screen. */
import { AppRegistry, PermissionsAndroid, Platform } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { t } from '../i18n';
import { haReader } from './haReaderHost';
import { haNotice } from './haStatus';
import { setHaBackgroundHost, setHaReader, stopHaBackground } from './homeAssistant';
import { serialized } from './queue';
import { keepCarLink, reuseCarWifi } from './transport';

/** ForwardService.TASK. */
const TASK = 'NbtForward';

/** This build can go on sending in the background. */
export const haBackgroundAvailable = typeof CarLink.startForward === 'function';

let started = false;
let finish: (() => void) | undefined;

/** Ends the headless task: the app's timers pause again once it is not in front. */
function finishTask(): void {
  started = false;
  finish?.();
  finish = undefined;
}

if (haBackgroundAvailable) {
  AppRegistry.registerHeadlessTask(TASK, () => () => {
    finish?.();
    return started ? new Promise<void>(resolve => { finish = resolve; }) : Promise.resolve();
  });
  CarLink.addListener('onForwardEnd', stopHaBackground);
  setHaReader(haReader);
  setHaBackgroundHost({
    start(text) {
      started = true;
      if (!CarLink.startForward!(t('ha.title'), text, t('ha.noticeStop'))) started = false;
      return started;
    },
    show: text => CarLink.showForward?.(text),
    end() {
      finishTask();
      CarLink.stopForward?.();
    },
    keep: keepCarLink,
    reuse: car => serialized(turn => (turn.stillWanted() ? reuseCarWifi(car) : Promise.resolve(false))),
    notice: haNotice,
  });
}

/** Android shows the notification, which carries Stop; without it nothing starts. */
export const haNoticeAllowed = (): boolean => CarLink.forwardAllowed?.() ?? false;

/** Asks Android for the notification where it asks at all (13 and later). */
export async function askHaNotice(): Promise<boolean> {
  if (Number(Platform.Version) >= 33) await PermissionsAndroid.request('android.permission.POST_NOTIFICATIONS');
  return haNoticeAllowed();
}
