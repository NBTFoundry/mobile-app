// SPDX-License-Identifier: MPL-2.0
/** Over the tabs: an update of this app is downloaded, with a button that starts it now (not
 * while something runs with the car, which a restart would cut; Later hides it until the app
 * opens again, when the update starts anyway); or a newer build is in the store, which only the
 * store brings: Update opens Google Play's update screen, or the app's store page when Play would
 * not install it from there, or, on a phone without Google Play, the build's GitHub release with its
 * APK; on iOS, TestFlight (Dismiss hides it until a newer one). */
import { useEffect, useState } from 'react';
import { AppState, Linking, Platform, StyleSheet, Text, View } from 'react-native';
import { CarLink } from '../../modules/car-link';
import { t } from '../i18n';
import { runningCount, useActivities } from '../store/activity';
import { restartForUpdate, runningRuntime, useAppUpdate } from '../store/appUpdate';
import type { Catalog } from '../store/catalog';
import { dismissStoreBuild, usePreferences } from '../store/preferences';
import { startPlayUpdate } from '../../modules/play-update';
import { usePlayAnswer } from '../store/playUpdate';
import {
  apkReleaseUrl, catalogStoreBuild, STORE_URL, storeBuildToOffer, storeOffer, TESTFLIGHT_URL,
} from '../store/storeBuild';
import { Button, useColors, useStyles } from '../ui/kit';

export function UpdateBar() {
  const styles = useStyles(makeStyles);
  const [later, setLater] = useState(false);
  const ready = useAppUpdate().phase === 'ready';
  const busy = runningCount(useActivities()) > 0;
  if (!ready || later || busy) return null;
  return (
    <View style={styles.bar} accessibilityLiveRegion="polite">
      <Text style={styles.title}>{t('update.bar')}</Text>
      <Text style={styles.detail}>{t('update.barDetail')}</Text>
      <View style={styles.buttons}>
        <Button label={t('common.later')} kind="plain" onPress={() => setLater(true)} />
        <Button label={t('update.barRestart')} onPress={() => void restartForUpdate()} />
      </View>
    </View>
  );
}

export function StoreBar({ catalog }: { catalog?: Catalog }) {
  const styles = useStyles(makeStyles);
  // The time, for a build the catalog holds back: when the bar came, the catalog was read or the
  // app came back to the front.
  const [shown, setShown] = useState(() => Date.now());
  useEffect(() => {
    const listening = AppState.addEventListener('change', state => { if (state === 'active') setShown(Date.now()); });
    return () => listening.remove();
  }, []);
  const play = usePlayAnswer();
  const [androidBuild] = useState(() => Platform.OS === 'android' && runningRuntime()
    ? CarLink.appVersion().code : undefined);
  const dismissed = usePreferences().storeDismissed;
  const newest = catalogStoreBuild(catalog, Platform.OS, Math.max(shown, catalog?.fetchedAt ?? 0));
  const fromCatalog = storeBuildToOffer(newest, runningRuntime(), dismissed, androidBuild);
  const offer = storeOffer(play, fromCatalog, dismissed);
  if (offer === undefined) return null;
  const ios = Platform.OS === 'ios';
  const update = () => void (ios ? Linking.openURL(TESTFLIGHT_URL) : startPlayUpdate().then(started => {
    if (started === 'unavailable' || started === 'failed') {
      // No Play Store app: the build's GitHub release, with Google Play's own APK.
      return Linking.openURL(STORE_URL)
        .catch(() => Linking.openURL(apkReleaseUrl(fromCatalog?.build === offer ? fromCatalog.version : undefined)));
    }
  })).catch(() => undefined);
  return (
    <View style={styles.bar} accessibilityLiveRegion="polite">
      <Text style={styles.title}>{t(ios ? 'storeBuild.titleIos' : 'storeBuild.title')}</Text>
      <Text style={styles.detail}>{t(ios ? 'storeBuild.detailIos' : 'storeBuild.detail')}</Text>
      <View style={styles.buttons}>
        <Button label={t('storeBuild.dismiss')} kind="plain" onPress={() => void dismissStoreBuild(offer)} />
        <Button label={t('storeBuild.update')} onPress={update} />
      </View>
    </View>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  bar: { gap: 2, marginHorizontal: 12, marginBottom: 8, paddingTop: 10, paddingBottom: 6, paddingHorizontal: 14,
    backgroundColor: colors.panel, borderRadius: colors.card, borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.glow },
  buttons: { flexDirection: 'row', justifyContent: 'flex-end', gap: 4, marginTop: 4 },
  title: { color: colors.text, fontSize: 14, fontWeight: '600' },
  detail: { color: colors.muted, fontSize: 13 },
});
