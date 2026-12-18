// SPDX-License-Identifier: MPL-2.0
/** Every application once, with its next step: updates first, then what the car runs, then
 * what can be added to it (store/appList.ts). Once the tab is long (store/appGroups.ts) the
 * last two fold by category and a search field over them narrows the tab to what it names. The catalog is read online when the user asks:
 * the button, or a pull on the list. */
import { useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { installerAvailable } from '../../modules/car-install';
import type { AppState } from '../App';
import { useConnection } from '../car/connection';
import { describeError } from '../car/messages';
import { install, installAll, refreshApps } from '../car/operations';
import { compareU64 } from '../protocol/bytes';
import { newestFor, type LibraryEntry } from '../store/library';
import { appGroups, FOLD_OVER, searchApps } from '../store/appGroups';
import { appItem, appList, type AppItem } from '../store/appList';
import { checkAppUpdate } from '../store/appUpdate';
import { fetchCatalog } from '../store/catalog';
import { useAppQuery } from '../store/folds';
import { heldLibrary, isDownloading, startDownload, useDownloads, type DownloadState } from '../store/downloads';
import { useBetas } from '../store/preferences';
import { AppIcon } from '../ui/AppIcon';
import { Body, Button, Heading, IconTile, Label, Panel, Pill, Progress, Row, Title, useColors, useStyles } from '../ui/kit';
import { LinkDot, Skeleton, type LinkState } from '../ui/motion';
import { formatWhen, t, tn } from '../i18n';
import { Dialog } from '../ui/Dialog';
import { ActivityDialog } from './ActivityDialog';
import { AppFolders } from './AppFolders';
import { AppSearch } from './AppSearch';
import { BetaOptIn } from './BetaOptIn';
import { WaitDialog } from './WaitNote';

function detailOf(item: AppItem, download: DownloadState | undefined): string | undefined {
  if (isDownloading(download)) return t('store.downloading', { percent: Math.floor(download.fraction * 100) });
  if (download) return download.problem;
  const next = item.target ?? item.wait?.version;
  if (item.onCar && next && item.installed) return `${item.installed.version} → ${next}`;
  if (item.onCar) return item.installed?.version ?? next;
  if (item.held && !item.online) return t('apps.downloaded', { version: item.held.info.version });
  const beta = (item.online ?? item.wait)?.prerelease ? `${t('store.beta')} · ` : '';
  return `${beta}${item.entry?.summary ?? item.held?.info.version ?? ''}` || undefined;
}

export function AppsScreen({ state }: { state: AppState }) {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  const { car, library, catalog } = state;
  const betas = useBetas();
  const downloads = useDownloads();
  const connection = useConnection();
  const [reading, setReading] = useState(false);
  const [readingCar, setReadingCar] = useState(false);
  const [problem, setProblem] = useState<string>();
  /** An install or update followed in a modal. */
  const [following, setFollowing] = useState<number>();
  const [askingBetas, setAskingBetas] = useState(false);
  const [setupPrompt, setSetupPrompt] = useState(false);
  /** An application whose newer version cannot be taken yet: why, in a dialog. */
  const [waiting, setWaiting] = useState<AppItem>();
  const ours = !!car && (!!car.desk || connection.carId === car.id);
  const link: LinkState = !car ? 'off' : car.desk || (ours && connection.state === 'connected') ? 'on'
    : ours && connection.state === 'joining' ? 'busy' : 'off';

  const readCar = async () => {
    if (!car) return;
    setReadingCar(true);
    const updated = await refreshApps(car);
    if (updated) state.updateCar(updated);
    setReadingCar(false);
  };
  /** Online: the catalog, and with it an update of this app. The car too when it is connected. */
  const check = async () => {
    setReading(true);
    setProblem(undefined);
    void checkAppUpdate(true);
    if (link === 'on') void readCar();
    try {
      state.setCatalog(await fetchCatalog());
    } catch (error) {
      setProblem(describeError(error));
    }
    setReading(false);
  };
  /** "Update all": the downloads first (online), then every package to the car in one action.
   * NBT Manager's own update goes alone (`askManagerFirst`): it can restart iDrive, and the car
   * may then offer more application updates, so the applications follow by hand once it is back. */
  const [updatingAll, setUpdatingAll] = useState(false);
  const [askManagerFirst, setAskManagerFirst] = useState(false);
  const updateAll = async (items: AppItem[]) => {
    if (!car || updatingAll) return;
    setUpdatingAll(true);
    await Promise.all(items.map(item => (item.step === 'get' && item.entry && item.online
      ? startDownload(item.entry, item.online) : true)));
    const now = heldLibrary();
    const entries = items.map(item => ({ item, held: newestFor(now, item.id) }))
      .filter((x): x is { item: AppItem; held: LibraryEntry } => !!x.held
        && (!x.item.installed || compareU64(x.held.info.sequence, x.item.installed.sequence) > 0))
      .map(x => x.held);
    setUpdatingAll(false);
    if (entries.length === 1) void install(car, entries[0]!, setFollowing).then(() => state.reloadCars());
    else if (entries.length) void installAll(car, entries, setFollowing).then(() => state.reloadCars());
  };
  const act = (item: AppItem) => {
    if (item.step === 'get' && item.entry && item.online) void startDownload(item.entry, item.online);
    else if (car && item.held && item.step !== 'none') {
      void install(car, item.held, setFollowing).then(() => state.reloadCars());
    }
  };

  const list = appList(car, library, catalog, betas);
  /** A long tab has a search field, and its sections fold by category. */
  const [query, setQuery] = useAppQuery();
  const everything = [...list.updates, ...list.onCar, ...list.more];
  const long = everything.length > FOLD_OVER;
  const onCarGroups = long && list.onCar.length ? appGroups(list.onCar, catalog) : undefined;
  const moreGroups = long && list.more.length ? appGroups(list.more, catalog) : undefined;
  /** What the search finds shows in place of the sections. */
  const found = long && query.trim() ? searchApps(everything, query, category => t(`category.${category}`)) : undefined;
  /** Applications the car runs with a version to take now; NBT Manager's own update goes alone. */
  const takes = (item: AppItem) => item.step === 'update' || item.step === 'get';
  const updatable = list.updates.filter(item => item.id !== 'manager' && takes(item));
  /** NBT Manager's update, when the car has one to take: Update all offers it first. */
  const managerUpdate = list.updates.find(item => item.id === 'manager' && takes(item));
  const showUpdateAll = managerUpdate ? updatable.length + list.updates.filter(item => item.wait).length > 0
    : updatable.length > 1;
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
  const dimmedRow = (item: AppItem) => (
    <Row key={item.id} dimmed icon={<AppIcon id={item.id} name={item.name} artwork={item.artwork} localKey={item.iconKey} />} title={item.name}
      detail={detailOf(item, downloads[item.id])} detailLines={1} onPress={() => setSetupPrompt(true)}
      right={<Pill dim label={t(item.held && !item.online ? 'app.tagInstall' : 'apps.get')}
        onPress={() => setSetupPrompt(true)} />} />
  );
  const row = (item: AppItem) => {
    const download = downloads[item.id];
    const busy = isDownloading(download);
    return (
      <Row key={item.id} icon={<AppIcon id={item.id} name={item.name} artwork={item.artwork} localKey={item.iconKey} />} title={item.name} detail={detailOf(item, download)}
        detailLines={1} onPress={() => state.go({ app: item.id })}
        right={busy ? undefined : item.wait ? <Pill dim onPress={() => setWaiting(item)}
          label={t(item.onCar ? 'app.tagUpdate' : 'apps.get')} />
          : item.step === 'none' ? undefined : <Pill filled={item.step !== 'get'} onPress={() => act(item)}
            label={t(item.step === 'get' ? 'apps.get' : item.step === 'update' ? 'app.tagUpdate' : 'app.tagInstall')} />}>
        {busy ? <Progress value={download.fraction} /> : null}
      </Row>
    );
  };
  const moreRow = (item: AppItem) => (car ? row(item) : dimmedRow(item));
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={reading} onRefresh={() => void check()} colors={[colors.accent]}
        progressBackgroundColor={colors.panel} tintColor={colors.accent} />}>
      <View style={styles.header}>
        <View style={styles.headerText}>{car ? <Label>{car.name}</Label> : null}<Title>{t('apps.title')}</Title></View>
        {car ? <Pressable accessibilityRole="button" onPress={() => state.go({ tab: 'car' })} hitSlop={12} style={styles.chip}>
          <LinkDot state={link} />
          <Text style={styles.chipText}>{t(link === 'on' ? 'car.connected' : link === 'busy' ? 'common.connecting' : 'car.notConnected')}</Text>
        </Pressable> : null}
      </View>
      {long ? <AppSearch value={query} onChange={setQuery} /> : null}
      {found ? <View>
        {found.length ? found.map(moreRow) : <Body muted>{t('apps.searchNone')}</Body>}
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
          {readingCar ? <Skeleton rows={2} />
            : car.apps === undefined ? <Row title={t('car.readApps')} detail={t('car.readToSee')} onPress={() => void readCar()} />
              : onCarGroups ? <AppFolders section="car" groups={onCarGroups} row={row} />
                : list.onCar.length ? list.onCar.map(row)
                  : list.updates.some(item => item.id !== 'manager') ? null : <Body muted>{t('car.noApps')}</Body>}
        </View> : null}
        {list.more.length || list.betaOnly ? <View>
          <Label>{t('apps.more')}</Label>
          {moreGroups ? <AppFolders section="more" groups={moreGroups} row={moreRow} /> : list.more.map(moreRow)}
          {list.betaOnly ? <Row dimmed={!car} icon={<IconTile name="flask" />} title={tn('betas.hidden', list.betaOnly)}
            detail={t('betas.hiddenDetail')} onPress={() => (car ? setAskingBetas(true) : setSetupPrompt(true))} /> : null}
        </View> : null}
      </>}
      {catalog ? <View style={styles.footer}>
        <Body muted>{t('apps.checked', { time: formatWhen(catalog.fetchedAt) })}</Body>
        <Button label={t('apps.check')} kind="plain" disabled={reading} onPress={() => void check()} />
      </View> : reading ? <Skeleton /> : <Panel>
        <Heading>{t('apps.findTitle')}</Heading>
        <Body muted>{t('apps.findBody')}</Body>
        <Button label={t('apps.find')} onPress={() => void check()} />
      </Panel>}
      {problem ? <Body>{problem}</Body> : null}
      {following !== undefined ? <ActivityDialog id={following} onClose={() => setFollowing(undefined)} /> : null}
      {askingBetas ? <BetaOptIn onClose={() => setAskingBetas(false)} /> : null}
      {setupPrompt ? <Dialog title={t('apps.setupTitle')} onClose={() => setSetupPrompt(false)}>
        <Body>{t('apps.setupDialogBody')}</Body>
        <Button label={t('apps.goToCar')} onPress={() => { setSetupPrompt(false); state.go({ tab: 'car' }); }} />
      </Dialog> : null}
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
      {waiting ? <WaitDialog state={state} car={car} item={waiting} onClose={() => setWaiting(undefined)}
        onRead={() => void readCar()} /> : null}
    </ScrollView>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 },
  header: { flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 },
  headerText: { flex: 1, minWidth: 160 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36 },
  chipText: { color: colors.muted, fontSize: 13 },
  footer: { alignItems: 'flex-start', gap: 4 },
});
