// SPDX-License-Identifier: MPL-2.0
/** A version the car's NBT Manager cannot read yet (a newer package format): which NBT Manager
 * it needs, and the way to NBT Manager's page, where its update is. */
import type { AppState } from '../App';
import { managerReading } from '../protocol/replies';
import type { AppItem } from '../store/appList';
import { Body, Button } from '../ui/kit';
import { Dialog } from '../ui/Dialog';
import { t } from '../i18n';

export function NeedsManager({ state, name, version, format, onLeave }: {
  state: AppState; name: string; version: string; format?: string; onLeave?: () => void;
}) {
  const manager = managerReading(format);
  return <>
    <Body>{manager ? t('apps.needsManager', { app: name, version, manager }) : t('apps.needsNewer', { app: name, version })}</Body>
    <Button label={t('apps.toManager')} onPress={() => {
      onLeave?.();
      state.go({ app: 'manager' });
    }} />
  </>;
}

/** The greyed step of an application on the Apps tab, pressed. */
export function NeedsManagerDialog({ state, item, onClose }: { state: AppState; item: AppItem; onClose: () => void }) {
  return item.needs ? <Dialog title={t('apps.needsTitle')} onClose={onClose}>
    <NeedsManager state={state} name={item.name} version={item.needs.version} format={item.needs.files[0]?.format}
      onLeave={onClose} />
  </Dialog> : null;
}
