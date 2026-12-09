// SPDX-License-Identifier: MPL-2.0
/** A transport preference belongs to the saved car, never to the Manager's listeners. */
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { CarLink } from '../../modules/car-link';
import { listApps, StoppedFollowing } from '../protocol/actions';
import { ProtocolError } from '../protocol/bytes';
import type { CarApp } from '../protocol/replies';
import { pairHosts } from '../protocol/opening';
import { CarError, CarSession, LinkError } from '../protocol/session';
import { isUsbTarget } from '../protocol/signing';
import type { WifiCode } from '../protocol/wifiCode';
import { loadCars, rememberApps, rememberConnection, savedConnection, usingConnection, type CarConnection, type CarRecord } from '../store/cars';
import { t } from '../i18n';
import { deviceSigner, nativeLink, linkCode } from './nativeLink';
import { act, anyListener } from './operations';
import { currentCarIp, onCarNetwork, releaseCarNetwork } from './transport';
import { usbAvailable } from './usbPairing';

/** `first` (the driver's choice): stops the actions queued before it and a Wi-Fi join under way.
 * A switch the app makes by itself passes false and waits its turn. */
export function switchConnection(car: CarRecord, method: 'usb' | 'wifi', wifi?: WifiCode,
  onStarted?: (id: number) => void, first = true): Promise<CarRecord | undefined> {
  return act(car.name, t('cars.connection'), t('common.connecting'), async (id, cancel) => ({
    value: await moveConnection(car, method, { wifi, id, cancel }),
    phase: 'done' as const, detail: t('cars.connectionSaved') }), onStarted, first);
}

/**
 * Puts `car` on `method` once the car there answers with this pairing, and keeps it. In the
 * actions' queue (switchConnection), or `inPlace` for a Wi-Fi join that gave way to the cable
 * (transport.ts): that action holds the queue and its network, and goes on with the result.
 */
export async function moveConnection(car: CarRecord, method: 'usb' | 'wifi',
  { wifi, id, cancel = { cancelled: false }, inPlace = false }: { wifi?: WifiCode; id?: number;
    cancel?: { cancelled: boolean }; inPlace?: boolean } = {}): Promise<CarRecord> {
  if (!inPlace) releaseCarNetwork();
  let completed = false;
  try {
    await activateKeepAwakeAsync('nbt-switch-connection');
    const current = (await loadCars()).cars.find(c => c.id === car.id && c.keyId === car.keyId);
    if (!current || cancel.cancelled) throw new StoppedFollowing();
    let connection: CarConnection | undefined = savedConnection(current, method);
    const discoveringWifi = !connection && method === 'wifi';
    if (!connection && method === 'usb') {
      if (!usbAvailable()) throw new LinkError('usb-unavailable');
      let target: string;
      try { target = await CarLink.openUsb!(null); }
      catch (error) { throw new LinkError(linkCode(error)); }
      if (!isUsbTarget(target)) throw new ProtocolError('bad-reply');
      connection = { connection: 'usb', usbId: target.slice(4, 36) };
    }
    if (!connection && wifi) connection = { connection: 'wifi', ...wifi, address: pairHosts('')[0]! };
    if (!connection) throw new ProtocolError('bad-reply');
    const requested = connection;
    const selected = usingConnection(current, requested);
    return await onCarNetwork(selected, async () => {
      let session: CarSession;
      let apps: CarApp[];
      let verified = requested;
      if (discoveringWifi) {
        const signer = deviceSigner(current.keyAlias, current.keyId);
        let found: { session: CarSession; apps: CarApp[] } | undefined;
        for (const host of pairHosts(currentCarIp())) {
          if (cancel.cancelled) throw new StoppedFollowing();
          const candidate = new CarSession(nativeLink, signer, host);
          try { found = { apps: await listApps(candidate), session: candidate }; break; }
          catch (error) { if (!(error instanceof LinkError)) throw error; }
        }
        if (!found || requested.connection === 'usb') throw new LinkError('refused');
        session = found.session;
        apps = found.apps;
        verified = { ...requested, address: session.host };
      } else {
        session = await anyListener(selected);
        apps = await listApps(session);
      }
      if (cancel.cancelled) throw new StoppedFollowing();
      const updated = await rememberConnection(current.id, current.keyId, verified);
      if (!updated) throw new StoppedFollowing();
      await rememberApps(current.id, apps);
      completed = true;
      return updated;
    }, id, true);
  } catch (error) {
    // A genuine Manager that rejects this existing key belongs to a different pairing.
    if (error instanceof CarError && error.status === 403) throw new LinkError('connection-wrong-car');
    throw error;
  } finally {
    deactivateKeepAwake('nbt-switch-connection');
    if (!completed && !inPlace) releaseCarNetwork();
  }
}
