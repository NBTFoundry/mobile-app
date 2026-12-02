// SPDX-License-Identifier: MPL-2.0
/** A version of an application that cannot be taken yet (store/appList.ts `waitFor`): why, and
 * the way forward. Applications download once a car is paired and its NBT Manager version read,
 * since that says which packages it installs. */
import type { AppState } from '../App';
import { refreshApps } from '../car/operations';
import { managerReading } from '../protocol/replies';
import type { AppItem, WaitReason } from '../store/appList';
import type { CarRecord } from '../store/cars';
import { Body, Button } from '../ui/kit';
import { Dialog } from '../ui/Dialog';
import { t, type Key } from '../i18n';

const TITLES: Record<WaitReason, Key> = { pair: 'apps.pairTitle', read: 'apps.readTitle', manager: 'apps.needsTitle' };

export function WaitNote({ state, car, reason, name, version, format, onLeave, onRead }: {
  state: AppState; car?: CarRecord; reason: WaitReason; name: string; version: string; format?: string;
  /** Before leaving this page, or starting the car's read. */
  onLeave?: () => void;
  /** Reads the car's applications (and its NBT Manager); the Apps tab follows it in its list. */
  onRead?: () => void;
}) {
  const manager = managerReading(format);
  const text = reason === 'pair' ? t('apps.pairFirst') : reason === 'read' ? t('apps.readFirst')
    : manager ? t('apps.needsManager', { app: name, version, manager }) : t('apps.needsNewer', { app: name, version });
  const press = () => {
    onLeave?.();
    if (reason === 'pair') state.go({ tab: 'car', page: 'pairing' });
    else if (reason === 'manager') state.go({ app: 'manager' });
    else if (onRead) onRead();
    else if (car) void refreshApps(car).then(updated => updated && state.updateCar(updated));
  };
  return <>
    <Body>{text}</Body>
    <Button label={t(reason === 'pair' ? 'common.pairCar' : reason === 'read' ? 'car.readApps' : 'apps.toManager')}
      onPress={press} />
  </>;
}

/** The greyed step of an application on the Apps tab, pressed. */
export function WaitDialog({ state, car, item, onClose, onRead }: {
  state: AppState; car?: CarRecord; item: AppItem; onClose: () => void; onRead?: () => void;
}) {
  const wait = item.wait;
  return wait ? <Dialog title={t(TITLES[wait.reason])} onClose={onClose}>
    <WaitNote state={state} car={car} reason={wait.reason} name={item.name} version={wait.version} format={wait.format}
      onLeave={onClose} onRead={onRead} />
  </Dialog> : null;
}
