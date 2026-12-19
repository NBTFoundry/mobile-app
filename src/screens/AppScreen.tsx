// SPDX-License-Identifier: MPL-2.0
/** An application on a car: its one next step on top (download, install, update), and the
 * rest behind a few rows, each a page of its own (AppSections.tsx), then Uninstall. */
import { useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import type { AppState } from '../App';
import { uninstall } from '../car/operations';
import { PERM } from '../protocol/permissions';
import type { AppSection } from '../route';
import { appItem, takesFiles, type AppItem } from '../store/appList';
import { makerOf } from '../store/appMaker';
import type { CarRecord } from '../store/cars';
import { useBetas } from '../store/preferences';
import { aboutText } from '../ui/about';
import { AppIcon } from '../ui/AppIcon';
import { MakerLine } from '../ui/AppMaker';
import { Body, Button, IconTile, Row, Title } from '../ui/kit';
import { t } from '../i18n';
import { Dialog } from '../ui/Dialog';
import { AppSectionScreen } from './AppSections';
import { NextStep } from './NextStep';

/** What the step brings, in two lines: what is new in that release, else what the application is. */
function leadOf(item: AppItem): string | undefined {
  const notes = item.entry?.releases.find(r => r.version === item.target)?.notes ?? [];
  const lines = notes.filter(line => !line.startsWith('### ')).map(line => line.replace(/^- /, ''));
  if (item.onCar && lines.length) return lines.slice(0, 2).join(' ');
  return aboutText(item.held?.info.text, item.entry?.summary).lead;
}

export function AppScreen({ state, car, appId, section }: {
  state: AppState; car?: CarRecord; appId: string; section?: AppSection;
}) {
  const betas = useBetas();
  const [confirming, setConfirming] = useState(false);
  const item = appItem(appId, car, state.library, state.catalog, betas);
  if (section) return <AppSectionScreen state={state} car={car} item={item} section={section} />;

  const manager = appId === 'manager';
  const installedApp = !!car && item.onCar && !manager;
  // A page on the phone, when a package of it on this phone declares one.
  const hasPage = installedApp && state.library.some(e => e.info.app === appId && (e.info.permissions ?? 0) & PERM.companion);
  // Files, unless what the phone knows of the version on the car says it takes none.
  const hasFiles = installedApp && takesFiles(item, state.library) !== false;
  const open = (next: AppSection) => state.go({ app: appId, carId: car?.id, section: next });
  // Confirmed on the car; Activity follows it.
  const remove = async () => {
    setConfirming(false);
    if (!car) return;
    state.go({ page: 'activity' });
    await uninstall(car, appId);
    await state.reloadCars();
  };

  return <ScrollView contentContainerStyle={styles.page}>
    <View style={styles.hero}>
      <AppIcon id={appId} name={item.name} artwork={item.artwork} localKey={item.iconKey} size={60} />
      <View style={styles.heroText}>
        <Title>{item.name}</Title>
        <MakerLine maker={makerOf(item.entry)} ours />
        <Body muted>{!car ? t('app.noCar') : !item.onCar ? t('app.notOnCar', { car: car.name })
          : item.installed ? t('app.onCar', { car: car.name, version: item.installed.version }) : car.name}</Body>
      </View>
    </View>
    <NextStep state={state} car={car} item={item} lead={leadOf(item)} />
    <View>
      {installedApp ? <>
        <Row icon={<IconTile name="sliders" />} title={t('app.settings')} detail={t('app.settingsDetail')} onPress={() => open('settings')} />
        {hasFiles ? <Row icon={<IconTile name="folder" />} title={t('files.title')} detail={t('app.filesDetail')}
          onPress={() => open('files')} /> : null}
      </> : null}
      {hasPage ? <Row icon={<IconTile name="phone" />} title={t('companion.title')} detail={t('companion.openDetail')}
        onPress={() => open('page')} /> : null}
      {item.held || item.entry ? <Row icon={<IconTile name="refresh" />} title={t('versions.title')}
        detail={t('versions.detail')} onPress={() => open('versions')} /> : null}
      {item.held || item.entry ? <Row icon={<IconTile name="info" />} title={t('app.about')} detail={t('app.aboutDetail')}
        onPress={() => open('about')} /> : null}
      {installedApp ? <Row icon={<IconTile name="help" />} title={t('app.help')} detail={t('app.helpDetail')}
        onPress={() => open('help')} /> : null}
    </View>
    {installedApp ? <Button label={t('app.uninstall')} kind="danger" onPress={() => setConfirming(true)} /> : null}
    {confirming ? <Dialog title={t('app.uninstallQuestion')} onClose={() => setConfirming(false)}>
      <Body>{t('app.uninstallBody', { app: item.name })}</Body>
      <Button label={t('app.requestUninstall')} kind="danger" onPress={() => void remove()} />
    </Dialog> : null}
  </ScrollView>;
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  heroText: { flex: 1, gap: 2 },
});
