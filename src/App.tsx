// SPDX-License-Identifier: MPL-2.0
/** NBT Manager: three tabs (the applications, the car, the rest), pages over them, and what
 * every screen shares. No router: the route is state here (route.ts). */
import { ObserveRoot, useObserve } from 'expo-observe';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Appearance, BackHandler, Linking, Platform, StatusBar, StyleSheet, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { setSystemLocale, t, useLanguage } from './i18n';
import { systemLocale } from './i18n/system';
import { parsePairLink } from './protocol/pairLink';
import { installerAvailable } from '../modules/car-install';
import { HOME, back, depth, guardRoute, shownKey, type Route, type Tab } from './route';
import { useCableFollow } from './car/cableFollow';
import './car/haBackgroundHost';
import { followHomeAssistant, setHaCars } from './car/homeAssistant';
import { refreshApps } from './car/operations';
import { loadCars, selectCar, type CarRecord } from './store/cars';
import { followAppUpdates } from './store/appUpdate';
import { followPlayUpdates } from './store/playUpdate';
import { currentCatalog, fetchCatalog, loadCachedCatalog, setLatestCatalog, type Catalog } from './store/catalog';
import { followReportUploads, sendQueued } from './bugreport/send';
import { flushOutbox, followCrashUploads } from './crash/upload';
import { bindLibrary } from './store/downloads';
import { prepareIosStorage } from './store/iosStorage';
import { appList } from './store/appList';
import { loadLibrary, type LibraryEntry } from './store/library';
import { loadPreferences, preferences, usePreferences } from './store/preferences';
import { EdgeSwipeBack } from './ui/EdgeSwipeBack';
import { Button, useColors, useStyles } from './ui/kit';
import { Enter } from './ui/motion';
import { setCarTheme } from './ui/theme';
import { ActivityBar } from './screens/ActivityBar';
import { ActivityScreen } from './screens/ActivityScreen';
import { AppScreen } from './screens/AppScreen';
import { AppsScreen } from './screens/AppsScreen';
import { DiscoverScreen } from './screens/DiscoverScreen';
import { CarScreen } from './screens/CarScreen';
import { CarToolScreen } from './screens/CarToolScreen';
import { CarsScreen } from './screens/CarsScreen';
import { DownloadsScreen } from './screens/DownloadsScreen';
import { HomeAssistantScreen } from './screens/HomeAssistantScreen';
import { InstallerScreen } from './screens/InstallerScreen';
import { KeysScreen } from './screens/KeysScreen';
import { LicensesScreen } from './screens/LicensesScreen';
import { MoreScreen } from './screens/MoreScreen';
import { PairScreen } from './screens/PairScreen';
import { ReportScreen } from './screens/ReportScreen';
import { StoreScreen } from './screens/StoreScreen';
import { TabBar } from './screens/TabBar';
import { StoreBar, UpdateBar } from './screens/UpdateBar';
import { WhatsNewSheet } from './screens/WhatsNewSheet';

export type { Route, Tab } from './route';

export type AppState = {
  cars: CarRecord[];
  car?: CarRecord;
  library: LibraryEntry[];
  libraryReady: boolean;
  setLibrary: (entries: LibraryEntry[]) => void;
  /** The online catalog read last (cached), until Apps reads it again. */
  catalog?: Catalog;
  setCatalog: (catalog: Catalog) => void;
  reloadCars: (select?: string) => Promise<void>;
  updateCar: (car: CarRecord) => void;
  /** Shows another screen; without `tab`, over the tab shown now. */
  go: (next: Omit<Route, 'tab'> & { tab?: Tab }) => void;
  back: () => void;
};

type Shown = { route: Route; from: 'right' | 'left' | 'none' };

// The phone's language, before the first screen; a saved choice follows (loadPreferences).
setSystemLocale(systemLocale());

function App() {
  useLanguage(); // every screen reads the language when it renders
  const colors = useColors();
  const styles = useStyles(makeStyles);
  const { appearance, betas } = usePreferences();
  const { markInteractive } = useObserve();
  const [shown, setShown] = useState<Shown>({ route: { tab: HOME }, from: 'none' });
  const [cars, setCars] = useState<CarRecord[]>([]);
  const [selected, setSelected] = useState<string>();
  const [library, setLibraryState] = useState<LibraryEntry[]>([]);
  const [libraryReady, setLibraryReady] = useState(false);
  const [catalog, setCatalogState] = useState<Catalog>();
  const setCatalog = useCallback((next: Catalog) => {
    setLatestCatalog(next);
    setCatalogState(next);
  }, []);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [carsReady, setCarsReady] = useState(false);
  const reloadVersion = useRef(0);
  const libraryNow = useRef<LibraryEntry[]>([]);
  const { route } = shown;

  const show = useCallback((next: Route) => {
    const safe = guardRoute(next, installerAvailable);
    setShown(old => ({ route: safe,
      from: depth(safe) > depth(old.route) ? 'right' : depth(safe) < depth(old.route) ? 'left' : 'none' }));
  }, []);
  const setLibrary = useCallback((entries: LibraryEntry[]) => {
    libraryNow.current = entries;
    setLibraryState(entries);
  }, []);

  const reloadCars = useCallback(async (select?: string) => {
    const version = ++reloadVersion.current;
    if (select) await selectCar(select);
    const loaded = await loadCars();
    if (version === reloadVersion.current) {
      setCars(loaded.cars);
      setSelected(loaded.selected);
      setCarsReady(true);
    }
    return loaded.cars.length;
  }, []);

  useEffect(() => {
    let live = true;
    bindLibrary(() => libraryNow.current, setLibrary);
    void loadPreferences().then(() => {
      if (live) setPreferencesReady(true);
    });
    // Without a car, the app opens on the tab that pairs one.
    void prepareIosStorage().then(() => reloadCars()).then(count => {
      if (live && !count) setShown(old => (depth(old.route) === 0 && old.route.tab === HOME ? { route: { tab: 'car' }, from: 'none' } : old));
    });
    void loadLibrary().then(entries => {
      if (live) { setLibrary(entries); setLibraryReady(true); }
    });
    // The cached copy only: the catalog is read online when the user asks in Apps.
    void loadCachedCatalog().then(cached => {
      if (live && cached) {
        setLatestCatalog(cached);
        setCatalogState(current => current ?? cached);
      }
    });
    return () => {
      live = false;
    };
  }, [reloadCars, setLibrary]);

  // A Wi-Fi code from another app opens pairing with it; the user still chooses to pair.
  useEffect(() => {
    const open = (url: string | null | undefined) => {
      const code = parsePairLink(url);
      if (code) show({ tab: 'car', page: 'pairing', pairCode: code });
    };
    void Linking.getInitialURL().then(open);
    const sub = Linking.addEventListener('url', event => open(event.url));
    return () => sub.remove();
  }, [show]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const previous = back(route);
      if (previous) show(previous);
      return !!previous;
    });
    return () => sub.remove();
  }, [route, show]);

  const car = cars.find(c => c.id === selected);
  // Plugged into the car: by cable; unplugged: by Wi-Fi again (Android).
  useCableFollow(car, reloadCars);
  // The selected car's theme, as its own screen shows; BMW's without a car.
  useEffect(() => setCarTheme(car?.theme), [car?.theme]);
  // Dialogs, the keyboard and the system bars follow the appearance chosen.
  useEffect(() => Appearance.setColorScheme(appearance === 'auto' ? 'unspecified' : appearance), [appearance]);
  const ready = preferencesReady && carsReady && libraryReady;
  // When the app opens: the catalog is read, always, and the car's applications when the
  // user chose that (More); failures stay quiet.
  const opened = useEffectEvent(() => {
    const { autoConnect } = preferences();
    if (autoConnect && car) void refreshApps(car).then(() => reloadCars());
    void fetchCatalog().then(next => {
      setCatalog(next);
      void flushOutbox(next);
      void sendQueued(next);
    }, () => undefined);
  });
  useEffect(() => {
    if (!ready) return;
    markInteractive();
    opened();
  }, [ready, markInteractive]);
  // The app's own update: looked for with no switch, downloaded, started the next time.
  useEffect(() => (ready ? followAppUpdates() : undefined), [ready]);
  // A new store build: Google Play says when it would install one on this phone.
  useEffect(() => (ready ? followPlayUpdates() : undefined), [ready]);
  // Scrubbed car crash reports: uploaded later on the phone's internet connection.
  useEffect(() => (ready ? followCrashUploads(currentCatalog) : undefined), [ready]);
  // A bug report written without a connection: sent once there is one.
  useEffect(() => (ready ? followReportUploads(currentCatalog) : undefined), [ready]);
  // HA Bridge's values to the user's Home Assistant, when set up in More: only over a link to
  // the car an action made, while the app is in front, or in the background when chosen too
  // (Android): the cars once read, as the forward may be going on when the screens come back.
  useEffect(() => { if (carsReady) setHaCars(cars); }, [cars, carsReady]);
  useEffect(() => (ready ? followHomeAssistant() : undefined), [ready]);

  const state: AppState = {
    cars, car, library, libraryReady, setLibrary, catalog, setCatalog,
    reloadCars: async select => { await reloadCars(select); },
    go: next => show({ ...next, tab: next.tab ?? route.tab, carId: next.app ? next.carId ?? car?.id : undefined }),
    back: () => show(back(route) ?? { tab: HOME }),
    updateCar: updated => setCars(list => list.map(c => (c.id === updated.id
      ? { ...c, apps: updated.apps, appsSeenAt: updated.appsSeenAt, theme: updated.theme ?? c.theme,
        manager: updated.manager !== undefined ? updated.manager : c.manager } : c))),
  };

  // An application's page is about the car it was opened for; a forgotten car closes it.
  const appCar = route.carId ? cars.find(c => c.id === route.carId) : undefined;
  let screen;
  if (route.page === 'licenses') screen = <LicensesScreen />;
  else if (route.page === 'keys') screen = <KeysScreen state={state} />;
  else if (route.page === 'pairing') screen = <PairScreen state={state} code={route.pairCode} />;
  else if (route.page === 'installer' && installerAvailable) screen = <InstallerScreen app={state} />;
  else if (route.page === 'cars') screen = <CarsScreen state={state} />;
  else if (route.page === 'activity') screen = <ActivityScreen />;
  else if (route.page === 'downloads') screen = <DownloadsScreen state={state} />;
  else if (route.page === 'report') screen = <ReportScreen state={state} />;
  else if (route.page === 'homeAssistant') screen = <HomeAssistantScreen state={state} />;
  // From Discover an application opens as a store shows it; its sections are the usual ones.
  else if (route.app && route.tab === 'discover' && !route.section) screen = <StoreScreen state={state} appId={route.app} />;
  else if (route.app && (!route.carId || appCar)) {
    screen = <AppScreen state={state} car={appCar} appId={route.app} section={route.section} />;
  }
  else if (route.tool && car) screen = <CarToolScreen state={state} car={car} tool={route.tool} />;
  else if (route.tab === 'car') screen = <CarScreen state={state} />;
  else if (route.tab === 'more') screen = <MoreScreen state={state} />;
  else if (route.tab === 'discover') screen = <DiscoverScreen state={state} />;
  else screen = <AppsScreen state={state} />;

  const paged = depth(route) > 0;
  return (
    <SafeAreaProvider>
    <SafeAreaView style={styles.page} edges={['top', 'bottom', 'left', 'right']}>
      <StatusBar barStyle={colors.isDark ? 'light-content' : 'dark-content'} />
      {paged ? (
        <View style={styles.back}><Button label={t('common.back')} kind="plain" onPress={state.back} /></View>
      ) : null}
      <EdgeSwipeBack enabled={Platform.OS === 'ios' && paged} onBack={state.back} style={styles.content}>
        <Enter key={shownKey(route, car?.id)} from={shown.from} style={styles.content}>{screen}</Enter>
      </EdgeSwipeBack>
      <WhatsNewSheet ready={ready} usedBefore={cars.length > 0 || library.length > 0} />
      {route.page === 'activity' || route.page === 'pairing' ? null
        : <><UpdateBar /><StoreBar catalog={catalog} /><ActivityBar onOpen={() => state.go({ page: 'activity' })} /></>}
      {paged ? null : <TabBar tab={route.tab} onTab={tab => show({ tab })}
        updates={!!car && appList(car, library, catalog, betas).updates.length > 0} />}
    </SafeAreaView>
    </SafeAreaProvider>
  );
}

export default ObserveRoot.wrap(App);

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  back: { alignItems: 'flex-start', paddingHorizontal: 8 },
  page: { flex: 1, backgroundColor: colors.page },
  content: { flex: 1 },
});
