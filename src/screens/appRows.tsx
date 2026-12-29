// SPDX-License-Identifier: MPL-2.0
/** What the Apps and Discover tabs share: the list (store/appList.ts), an application's row
 * with its next step as a button, the header, the catalog's footer and the dialogs a row opens.
 * The catalog is read online when the user asks: the button, or a pull on the list. */
import { useState, type ReactElement, type ReactNode } from 'react';
import { Pressable, RefreshControl, StyleSheet, Text, View, type RefreshControlProps } from 'react-native';
import type { AppState } from '../App';
import { useConnection } from '../car/connection';
import { describeError } from '../car/messages';
import { install } from '../car/installs';
import { refreshApps } from '../car/operations';
import { appList, type AppItem, type AppList } from '../store/appList';
import { makerOf } from '../store/appMaker';
import { checkAppUpdate } from '../store/appUpdate';
import { fetchCatalog } from '../store/catalog';
import { isDownloading, startDownload, useDownloads, type DownloadState } from '../store/downloads';
import { useBetas } from '../store/preferences';
import { AppIcon } from '../ui/AppIcon';
import { MakerLine } from '../ui/AppMaker';
import { Body, Button, Heading, Label, Panel, Pill, Progress, Row, Title, useColors, useStyles } from '../ui/kit';
import { LinkDot, Skeleton, type LinkState } from '../ui/motion';
import { formatWhen, t } from '../i18n';
import { Dialog } from '../ui/Dialog';
import { ActivityDialog } from './ActivityDialog';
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

export type AppRows = {
  list: AppList;
  link: LinkState;
  readingCar: boolean;
  readCar: () => Promise<void>;
  /** The row's button: download, or send the downloaded package to the car. */
  act: (item: AppItem) => void;
  /** Follows an install or update in a dialog. */
  follow: (activity: number | undefined) => void;
  askSetup: () => void;
  askBetas: () => void;
  /** An application with its next step as a button (before a car is paired, the button says to
   * pair one); a press opens its page. */
  row: (item: AppItem) => ReactNode;
  /** The same in the catalog, where the page is the store's (StoreScreen); what the car already
   * runs is marked, its next step left to that page and to Apps. */
  catalogRow: (item: AppItem) => ReactNode;
  header: (title: string) => ReactNode;
  /** When the catalog was read and the button that reads it again; any problem doing so. */
  footer: ReactNode;
  dialogs: ReactNode;
  refresh: ReactElement<RefreshControlProps>;
};

export function useAppRows(state: AppState): AppRows {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  const { car, library, catalog } = state;
  const betas = useBetas();
  const downloads = useDownloads();
  const connection = useConnection();
  const [reading, setReading] = useState(false);
  const [readingCar, setReadingCar] = useState(false);
  const [problem, setProblem] = useState<string>();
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
  const act = (item: AppItem) => {
    if (item.step === 'get' && item.entry && item.online) void startDownload(item.entry, item.online, car);
    else if (car && item.held && item.step !== 'none') {
      void install(car, item.held, setFollowing).then(() => state.reloadCars());
    }
  };

  const icon = (item: AppItem) => <AppIcon id={item.id} name={item.name} artwork={item.artwork} localKey={item.iconKey} />;
  // Another developer's application says so under its name.
  const maker = (item: AppItem) => <MakerLine maker={makerOf(item.entry)} />;
  const row = (item: AppItem) => {
    const download = downloads[item.id];
    const busy = isDownloading(download);
    return (
      <Row key={item.id} icon={icon(item)} title={item.name} badge={maker(item)} detail={detailOf(item, download)}
        detailLines={1} onPress={() => state.go({ app: item.id })}
        right={busy ? undefined : !car ? <Pill dim label={t(item.held && !item.online ? 'app.tagInstall' : 'apps.get')}
          onPress={() => setSetupPrompt(true)} />
          : item.wait ? <Pill dim onPress={() => setWaiting(item)} label={t(item.onCar ? 'app.tagUpdate' : 'apps.get')} />
            : item.step === 'none' ? undefined : <Pill filled={item.step !== 'get'} onPress={() => act(item)}
              label={t(item.step === 'get' ? 'apps.get' : item.step === 'update' ? 'app.tagUpdate' : 'app.tagInstall')} />}>
        {busy ? <Progress value={download.fraction} /> : null}
      </Row>
    );
  };
  const catalogRow = (item: AppItem) => (car && item.onCar
    ? <Row key={item.id} icon={icon(item)} title={item.name} badge={maker(item)} detail={item.installed?.version} detailLines={1}
      tag={t('app.tagInstalled')} onPress={() => state.go({ app: item.id })} />
    : row(item));

  return {
    list: appList(car, library, catalog, betas), link, readingCar, readCar, act, follow: setFollowing,
    askSetup: () => setSetupPrompt(true), askBetas: () => setAskingBetas(true), row, catalogRow,
    header: title => (
      <View style={styles.header}>
        <View style={styles.headerText}>{car ? <Label>{car.name}</Label> : null}<Title>{title}</Title></View>
        {car ? <Pressable accessibilityRole="button" onPress={() => state.go({ tab: 'car' })} hitSlop={12} style={styles.chip}>
          <LinkDot state={link} />
          <Text style={styles.chipText}>{t(link === 'on' ? 'car.connected' : link === 'busy' ? 'common.connecting' : 'car.notConnected')}</Text>
        </Pressable> : null}
      </View>
    ),
    footer: <>
      {catalog ? <View style={styles.footer}>
        <Body muted>{t('apps.checked', { time: formatWhen(catalog.fetchedAt) })}</Body>
        <Button label={t('apps.check')} kind="plain" disabled={reading} onPress={() => void check()} />
      </View> : reading ? <Skeleton /> : <Panel>
        <Heading>{t('apps.findTitle')}</Heading>
        <Body muted>{t('apps.findBody')}</Body>
        <Button label={t('apps.find')} onPress={() => void check()} />
      </Panel>}
      {problem ? <Body>{problem}</Body> : null}
    </>,
    dialogs: <>
      {following !== undefined ? <ActivityDialog id={following} onClose={() => setFollowing(undefined)} /> : null}
      {askingBetas ? <BetaOptIn onClose={() => setAskingBetas(false)} /> : null}
      {setupPrompt ? <Dialog title={t('apps.setupTitle')} onClose={() => setSetupPrompt(false)}>
        <Body>{t('apps.setupDialogBody')}</Body>
        <Button label={t('apps.goToCar')} onPress={() => { setSetupPrompt(false); state.go({ tab: 'car' }); }} />
      </Dialog> : null}
      {waiting ? <WaitDialog state={state} car={car} item={waiting} onClose={() => setWaiting(undefined)}
        onRead={() => void readCar()} /> : null}
    </>,
    refresh: <RefreshControl refreshing={reading} onRefresh={() => void check()} colors={[colors.accent]}
      progressBackgroundColor={colors.panel} tintColor={colors.accent} />,
  };
}

/** The page of a tab that lists applications. */
export const appPage = { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 } as const;

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', gap: 8 },
  headerText: { flex: 1, minWidth: 160 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36 },
  chipText: { color: colors.muted, fontSize: 13 },
  footer: { alignItems: 'flex-start', gap: 4 },
});
