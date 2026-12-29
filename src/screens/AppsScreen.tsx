// SPDX-License-Identifier: MPL-2.0
/** What the selected car runs, each application with its next step: updates first, then the
 * rest (store/appList.ts). With many of them (store/appGroups.ts) they fold by category under
 * a search field. What can be added is on the Discover tab. */
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { installerAvailable } from '../../modules/car-install';
import type { AppState } from '../App';
import { install, installAll } from '../car/installs';
import { compareU64 } from '../protocol/bytes';
import { carPlatform } from '../protocol/platform';
import { appGroups, FOLD_OVER, searchApps } from '../store/appGroups';
import { appItem, type AppItem } from '../store/appList';
import { heldLibrary, isDownloading, startDownload, useDownloads } from '../store/downloads';
import { useAppQuery } from '../store/folds';
import { newestFor, type LibraryEntry } from '../store/library';
import { useBetas } from '../store/preferences';
import { AppIcon } from '../ui/AppIcon';
import { Body, Button, Heading, Label, Panel, Pill, Progress, Row } from '../ui/kit';
import { Skeleton } from '../ui/motion';
import { t, tn } from '../i18n';
import { Dialog } from '../ui/Dialog';
import { AppFolders } from './AppFolders';
import { AppSearch } from './AppSearch';
import { appPage, useAppRows } from './appRows';

export function AppsScreen({ state }: { state: AppState }) {
  const { car, library, catalog } = state;
  const betas = useBetas();
  const downloads = useDownloads();
  const rows = useAppRows(state);
  const { list, row, act } = rows;
  /** "Update all": the downloads first (online), then every package to the car in one action.
   * NBT Manager's own update goes alone (`askManagerFirst`): it can restart iDrive, and the car
   * may then offer more application updates, so the applications follow by hand once it is back. */
  const [updatingAll, setUpdatingAll] = useState(false);
  const [askManagerFirst, setAskManagerFirst] = useState(false);
  const updateAll = async (items: AppItem[]) => {
    if (!car || updatingAll) return;
    setUpdatingAll(true);
    await Promise.all(items.map(item => (item.step === 'get' && item.entry && item.online
      ? startDownload(item.entry, item.online, car) : true)));
    const now = heldLibrary();
    const entries = items.map(item => ({ item, held: newestFor(now, item.id, carPlatform(car)) }))
      .filter((x): x is { item: AppItem; held: LibraryEntry } => !!x.held
        && (!x.item.installed || compareU64(x.held.info.sequence, x.item.installed.sequence) > 0))
      .map(x => x.held);
    setUpdatingAll(false);
    if (entries.length === 1) void install(car, entries[0]!, rows.follow).then(() => state.reloadCars());
    else if (entries.length) void installAll(car, entries, rows.follow).then(() => state.reloadCars());
  };

  /** With many applications on the car: a search field, and they fold by category. */
  const [query, setQuery] = useAppQuery('apps');
  const mine = [...list.updates, ...list.onCar];
  const long = mine.length > FOLD_OVER;
  const groups = long && list.onCar.length ? appGroups(list.onCar, catalog) : undefined;
  /** What the search finds shows in place of the sections. */
  const found = long && query.trim() ? searchApps(mine, query, category => t(`category.${category}`)) : undefined;
  /** Applications the car runs with a version to take now; NBT Manager's own update goes alone. */
  const takes = (item: AppItem) => item.step === 'update' || item.step === 'get';
  const updatable = list.updates.filter(item => item.id !== 'manager' && takes(item));
  /** NBT Manager's update, when the car has one to take: Update all offers it first. */
  const managerUpdate = list.updates.find(item => item.id === 'manager' && takes(item));
  const showUpdateAll = managerUpdate ? updatable.length + list.updates.filter(item => item.wait).length > 0
    : updatable.length > 1;
  /** Before a car is paired: NBT Manager itself, to download for the installer. */
  const managerItem = !car && installerAvailable ? appItem('manager', car, library, catalog, betas) : undefined;
  const managerDetail = (item: AppItem) => {
    const download = downloads[item.id];
    if (isDownloading(download)) return t('store.downloading', { percent: Math.floor(download.fraction * 100) });
    if (download) return download.problem;
    if (item.held && !item.online) return t('apps.downloaded', { version: item.held.info.version });
    const ver = item.target ?? item.entry?.releases[0]?.version;
    return ver ? `${t('apps.managerForInstaller')} · ${ver}` : t('apps.managerForInstaller');
  };
  const managerRow = (item: AppItem) => {
    const download = downloads[item.id];
    const busy = isDownloading(download);
    return (
      <Row key={item.id} icon={<AppIcon id={item.id} name={item.name} artwork={item.artwork} localKey={item.iconKey} />} title={item.name}
        detail={managerDetail(item)} detailLines={1} onPress={() => state.go({ app: item.id })}
        right={busy ? undefined : item.step === 'get' ? <Pill filled onPress={() => act(item)} label={t('apps.get')} />
          : item.held && installerAvailable ? <Pill onPress={() => state.go({ tab: 'car', page: 'installer' })} label={t('app.tagInstall')} />
            : undefined}>
        {busy ? <Progress value={download.fraction} /> : null}
      </Row>
    );
  };
  return (
    <ScrollView contentContainerStyle={appPage} keyboardShouldPersistTaps="handled" refreshControl={rows.refresh}>
      {rows.header(t('apps.title'))}
      {long ? <AppSearch value={query} onChange={setQuery} /> : null}
      {found ? <View>
        {found.length ? found.map(row) : <Body muted>{t('apps.searchNone')}</Body>}
      </View> : <>
        {!car ? <Panel>
          <Label>{t('apps.setupEyebrow')}</Label>
          <Heading>{t('apps.setupTitle')}</Heading>
          <Body muted>{t('apps.setupBody')}</Body>
          <Button label={t('apps.goToCar')} onPress={() => state.go({ tab: 'car' })} />
        </Panel> : null}
        {!car && managerItem && (managerItem.entry || managerItem.held) ? <View>
          <Label>{t('apps.forInstaller')}</Label>
          {managerRow(managerItem)}
        </View> : null}
        {list.updates.length ? <View>
          <Label>{tn('apps.updates', list.updates.length)}</Label>
          {list.updates.map(row)}
          {car && showUpdateAll ? <Button label={t('apps.updateAll')} disabled={updatingAll}
            onPress={() => (managerUpdate ? setAskManagerFirst(true) : void updateAll(updatable))} /> : null}
        </View> : null}
        {car ? <View>
          <Label>{t('apps.onCar')}</Label>
          {rows.readingCar ? <Skeleton rows={2} />
            : car.apps === undefined ? <Row title={t('car.readApps')} detail={t('car.readToSee')} onPress={() => void rows.readCar()} />
              : groups ? <AppFolders section="car" groups={groups} row={row} />
                : list.onCar.length ? list.onCar.map(row)
                  : list.updates.some(item => item.id !== 'manager') ? null : <>
                    <Body muted>{t('car.noApps')}</Body>
                    <Button label={t('apps.findApps')} kind="plain" onPress={() => state.go({ tab: 'discover' })} />
                  </>}
        </View> : null}
      </>}
      {rows.footer}
      {rows.dialogs}
      {askManagerFirst && managerUpdate ? <Dialog title={t('apps.managerFirstTitle')} onClose={() => setAskManagerFirst(false)}>
        <Body>{t('apps.managerFirstBody')}</Body>
        <Button label={t('apps.managerFirst')} onPress={() => {
          setAskManagerFirst(false);
          void updateAll([managerUpdate]);
        }} />
        {updatable.length ? <Button label={t('apps.appsOnly')} kind="plain" onPress={() => {
          setAskManagerFirst(false);
          void updateAll(updatable);
        }} /> : null}
      </Dialog> : null}
    </ScrollView>
  );
}
