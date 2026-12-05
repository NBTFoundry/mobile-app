// SPDX-License-Identifier: MPL-2.0
/** Cable pairing shares sessions and car approval; it never enters a network flow. */
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { AppState } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { realWait, followStatus, StoppedFollowing } from '../protocol/actions';
import { fromAscii, ProtocolError } from '../protocol/bytes';
import { CarError, CarSession, LinkError } from '../protocol/session';
import { isUsbTarget, keyId, pairBody } from '../protocol/signing';
import { newCarId, saveCar, type CarRecord } from '../store/cars';
import { updateActivity } from '../store/activity';
import { t } from '../i18n';
import { phoneName } from './phoneName';
import { act, refreshApps } from './operations';
import { releaseCarNetwork } from './transport';
import { createKey, deviceSigner, nativeLink, removeKey, linkCode } from './nativeLink';

export const usbAvailable = () => !!CarLink.openUsb && !!CarLink.usbAvailable?.();

export function pairUsbCar(onStarted?: (id: number) => void): Promise<CarRecord | undefined> {
  return act(t('usb.car'), t('pair.title'), t('usb.connect'), async (activity, cancel) => {
    if (!usbAvailable()) throw new LinkError('usb-unavailable');
    releaseCarNetwork();
    await activateKeepAwakeAsync('nbt-usb-pair');
    const id = newCarId(), alias = `car-${id}`;
    let paired = false;
    try {
      let target = '';
      const deadline = Date.now() + 120_000;
      while (!target) {
        if (cancel.cancelled || AppState.currentState === 'background') throw new StoppedFollowing();
        try { target = await CarLink.openUsb!(null); }
        catch (error) {
          const code = linkCode(error);
          if (!['usb-cable', 'usb-unlock', 'usb-lost'].includes(code)) throw new LinkError(code);
          updateActivity(activity, { detail: t(code === 'usb-unlock' ? 'usb.unlock' : 'usb.connect') });
          if (Date.now() >= deadline) throw new LinkError(code);
          await realWait(1000);
        }
      }
      if (!isUsbTarget(target)) throw new ProtocolError('bad-reply');
      if (cancel.cancelled || AppState.currentState === 'background') throw new StoppedFollowing();
      const key = await createKey(alias);
      const signer = deviceSigner(alias, keyId(key.publicKey));
      const session = new CarSession(nativeLink, signer, target);
      const proposal = await session.ok('/v1/pair', { kind: 'text', text: fromAscii(pairBody(phoneName(), key.publicKey)) })
        .catch(error => { throw error instanceof CarError && error.status === 403 ? new CarError(403, 'pairing-closed') : error; });
      if (proposal.status !== 202 || proposal.body !== 'PAIR\tpending\tusb\n') throw new ProtocolError('bad-reply');
      updateActivity(activity, { detail: t('usb.confirm'), stage: 'confirm' });
      const result = await followStatus(session, { cancel, wait: realWait, onStatus: () => undefined }, 90_000);
      if (result.state !== 'paired') return { value: undefined, phase: 'refused', detail: t('error.stopped') };
      if (result.usb !== target) throw new ProtocolError('bad-reply');
      const car: CarRecord = { connection: 'usb', usbId: target.slice(4, 36), id, name: t('usb.car'),
        keyAlias: alias, keyId: signer.keyId, protection: key.protection };
      await saveCar(car, true);
      paired = true;
      return { value: car, phase: 'done', detail: t('op.paired') };
    } finally {
      if (!paired) {
        CarLink.closeUsb?.();
        await removeKey(alias);
      }
      deactivateKeepAwake('nbt-usb-pair');
    }
  }, onStarted, true).then(async car => {
    if (car) await refreshApps(car);
    return car;
  });
}
