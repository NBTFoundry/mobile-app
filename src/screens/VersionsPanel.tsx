// SPDX-License-Identifier: MPL-2.0
/** An application's versions: the catalog's, the one on this phone and the car's, newest first.
 * Any of them can be downloaded and installed; an older one replaces the car's once the driver
 * chooses Install on the car ("Install, even if older" before NBT Manager 0.20.2; NBT Manager
 * itself only goes forward). */
import { useState } from 'react';
import { View } from 'react-native';
import type { AppState } from '../App';
import { install } from '../car/installs';
import { compareU64 } from '../protocol/bytes';
import { fileFormat } from '../protocol/packageHeader';
import { versionsOf, waitFor, type AppItem, type VersionItem } from '../store/appList';
import type { CarRecord } from '../store/cars';
import { isDownloading, startDownload, useDownloads } from '../store/downloads';
import { downloadSize } from '../store/patches';
import { useBetas } from '../store/preferences';
import { Body, Button, ProgressButton, Row, formatSize } from '../ui/kit';
import { Dialog } from '../ui/Dialog';
import { PackageAbout } from '../ui/PackageAbout';
import { formatDate, t } from '../i18n';
import { ActivityDialog } from './ActivityDialog';
import { WaitNote } from './WaitNote';

/** NBT Manager 0.20.2 and later install an older version with their plain Install. */
const MANAGER_PLAIN_INSTALL = '20002';
const plainInstall = (car?: CarRecord) => !!car?.manager && compareU64(car.manager.sequence, MANAGER_PLAIN_INSTALL) >= 0;

const sizeOf = (v: VersionItem) => v.release?.files.reduce((sum, f) => sum + f.size, 0) ?? v.held?.size;

function detailOf(v: VersionItem): string {
  const size = sizeOf(v);
  return [v.release?.prerelease ? t('store.beta') : undefined, v.release?.date ? formatDate(v.release.date) : undefined,
    size ? formatSize(size) : undefined].filter(Boolean).join(' · ');
}

/** One version: what it brings, and its next step (download, then install). */
function VersionDialog({ state, car, item, v, onInstall, onClose }: {
  state: AppState; car?: CarRecord; item: AppItem; v: VersionItem;
  onInstall: (held: NonNullable<VersionItem['held']>) => void; onClose: () => void;
}) {
  const download = useDownloads()[item.id];
  const info = v.held?.info ?? v.release;
  const title = `${item.name} ${v.version}`;
  if (v.installed) {
    return <Dialog title={title} onClose={onClose}>
      {info ? <PackageAbout info={info} summary={item.entry?.summary} notes={v.release?.notes} expanded /> : null}
    </Dialog>;
  }

  const manager = item.id === 'manager';
  // A download waits for a paired car and its NBT Manager version; a newer package format than it
  // reads, for its update.
  const format = v.held ? fileFormat(v.held.info) : v.release?.files[0]?.format;
  const wait = waitFor(item.id, car, format, !v.held);
  const older = !!item.installed && compareU64(v.sequence, item.installed.sequence) < 0;
  const replaced = item.held && item.held !== v.held ? item.held.info.version : undefined;
  return <Dialog title={title} onClose={onClose}>
    {info ? <PackageAbout info={info} summary={item.entry?.summary} notes={v.release?.notes} /> : null}
    {older ? <Body>{manager ? t('versions.managerOlder')
      : t(plainInstall(car) ? 'versions.olderInstall' : 'versions.older', { version: item.installed!.version })}</Body> : null}
    {wait ? <WaitNote state={state} car={car} reason={wait} name={item.name} version={v.version} format={format}
      onLeave={onClose} />
      : older && manager ? null : v.held ? (car
      ? <Button label={t(older ? 'versions.goBack' : item.onCar ? 'app.updateTo' : 'app.installVersion', { version: v.version })}
        onPress={() => onInstall(v.held!)} />
      : <Body>{t('app.pairToInstall')}</Body>)
      : v.release && item.entry ? <>
        {isDownloading(download)
          ? <ProgressButton value={download.fraction} label={t('store.downloading', { percent: Math.floor(download.fraction * 100) })} />
          : <Button label={t('store.download', { size: formatSize(downloadSize(v.release, item.id, car, state.library)) })}
            onPress={() => startDownload(item.entry!, v.release!, car)} />}
        {download && !isDownloading(download) ? <Body>{download.problem}</Body> : null}
        {replaced ? <Body muted>{t('versions.replaces', { version: replaced })}</Body> : null}
      </> : null}
  </Dialog>;
}

export function VersionsPanel({ state, car, item }: { state: AppState; car?: CarRecord; item: AppItem }) {
  const betas = useBetas();
  const [chosen, setChosen] = useState<string>();
  /** An install followed in a modal, and whether it goes back to an older version. */
  const [following, setFollowing] = useState<{ id: number; older: boolean }>();
  const versions = versionsOf(item, state.library, betas, car);
  const manager = item.id === 'manager';
  const picked = versions.find(v => v.sequence === chosen);
  const send = (held: NonNullable<VersionItem['held']>) => {
    if (!car) return;
    const older = !!item.installed && compareU64(held.info.sequence, item.installed.sequence) < 0;
    setChosen(undefined);
    void install(car, held, id => setFollowing({ id, older })).then(() => state.reloadCars());
  };
  return <>
    <Body muted>{t(manager ? 'versions.introManager' : 'versions.intro')}</Body>
    {versions.length ? <View>{versions.map(v => <Row key={v.sequence} title={v.version} detail={detailOf(v) || undefined}
      tag={v.installed ? t('app.tagInstalled') : v.held ? t('apps.onPhone') : undefined}
      onPress={!v.installed || v.release || v.held ? () => setChosen(v.sequence) : undefined} />)}</View>
      : <Body muted>{t('versions.none')}</Body>}
    {picked ? <VersionDialog state={state} car={car} item={item} v={picked} onInstall={send}
      onClose={() => setChosen(undefined)} /> : null}
    {following ? <ActivityDialog id={following.id} onClose={() => setFollowing(undefined)}
      hint={following.older ? t(plainInstall(car) ? 'versions.onCarInstall' : 'versions.onCar') : undefined}
      note={manager ? t('app.managerFinish') : undefined} /> : null}
  </>;
}
