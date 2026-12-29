// SPDX-License-Identifier: MPL-2.0
/** An application's one next step, as a panel: download the newer release, send the downloaded
 * package to the car, or why neither can be done yet. Shared by the application's page
 * (AppScreen) and its page in Discover (StoreScreen). */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { installerAvailable } from '../../modules/car-install';
import type { AppState } from '../App';
import { install } from '../car/installs';
import type { AppItem } from '../store/appList';
import type { CarRecord } from '../store/cars';
import { carPlatform } from '../protocol/platform';
import { listsNewest } from '../store/catalog';
import { isDownloading, startDownload, useDownloads } from '../store/downloads';
import { downloadSize } from '../store/patches';
import { Body, Button, Panel, ProgressButton, Strong, formatSize } from '../ui/kit';
import { Lottie } from '../ui/Lottie';
import { t } from '../i18n';
import { ActivityDialog } from './ActivityDialog';
import { WaitNote } from './WaitNote';

/** `lead`: two lines about what the step brings, under its title. */
export function NextStep({ state, car, item, lead }: { state: AppState; car?: CarRecord; item: AppItem; lead?: string }) {
  const download = useDownloads()[item.id];
  /** An install or update followed in a modal. */
  const [following, setFollowing] = useState<number>();
  const [opened] = useState(() => Date.now());
  const manager = item.id === 'manager';
  const size = item.online ? downloadSize(item.online, item.id, car, state.library) : 0;
  const send = () => {
    if (car && item.held) void install(car, item.held, setFollowing).then(() => state.reloadCars());
  };
  return <>
    {item.step === 'get' && item.entry && item.online ? <Panel>
      <View style={styles.lead}><Strong>{t('app.online', { version: item.online.version })}</Strong>
        {lead ? <Body lines={2} muted>{lead}</Body> : null}</View>
      {isDownloading(download)
        ? <ProgressButton value={download.fraction} label={t('store.downloading', { percent: Math.floor(download.fraction * 100) })} />
        : <Button label={t('store.download', { size: formatSize(size) })} onPress={() => startDownload(item.entry!, item.online!, car)} />}
      {download && !isDownloading(download) ? <Body>{download.problem}</Body> : null}
    </Panel> : item.step !== 'none' && item.held ? <Panel>
      <View style={styles.lead}><Strong>{t('app.isReady', { version: item.held.info.version })}</Strong>
        {lead ? <Body lines={2} muted>{lead}</Body> : null}</View>
      <Button label={t(item.step === 'update' ? 'app.updateTo' : 'app.installVersion', { version: item.held.info.version })}
        onPress={send} />
    </Panel> : item.wait ? <Panel>
      <View style={styles.lead}><Strong>{t('app.online', { version: item.wait.version })}</Strong>
        {lead ? <Body lines={2} muted>{lead}</Body> : null}</View>
      <WaitNote state={state} car={car} reason={item.wait.reason} name={item.name} version={item.wait.version}
        format={item.wait.format} />
    </Panel> : !car && manager && item.held && installerAvailable ? <Panel>
      <Strong>{t('app.isReady', { version: item.held.info.version })}</Strong>
      <Body muted>{t('app.managerInstallerReady')}</Body>
      <Button label={t('car.startInstall')} onPress={() => state.go({ tab: 'car', page: 'installer' })} />
    </Panel> : !car ? <Panel>
      {lead ? <Body lines={3} muted>{lead}</Body> : null}
      <Body>{t('app.pairToInstall')}</Body>
      <Button label={t('apps.goToCar')} onPress={() => state.go({ tab: 'car' })} />
    </Panel> : item.onCar ? (listsNewest(state.catalog, item.id, opened, carPlatform(car)) ? <View style={styles.done}>
      <Lottie name="done" size={32} /><Body muted>{t('common.upToDate')}</Body>
    </View> : null) : <Panel>
      <Body muted>{t('app.addPackage')}</Body>
      <Button label={t('app.openLibrary')} kind="plain" onPress={() => state.go({ tab: 'more', page: 'downloads' })} />
    </Panel>}
    {following !== undefined ? <ActivityDialog id={following} onClose={() => setFollowing(undefined)}
      note={manager ? t('app.managerFinish') : undefined} /> : null}
  </>;
}

const styles = StyleSheet.create({
  done: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  lead: { gap: 4 },
});
