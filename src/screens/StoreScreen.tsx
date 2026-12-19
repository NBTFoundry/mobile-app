// SPDX-License-Identifier: MPL-2.0
/** An application's page in Discover, as a store shows it: what it is and who makes it, its next
 * step (download, then install), its screenshot when the catalog has one, and what it says about
 * itself (with another developer's, that its problems go to them). Its
 * settings, files and the rest are on its page under Apps, once the car runs it. */
import { ScrollView, StyleSheet, View } from 'react-native';
import type { AppState } from '../App';
import { categoryOf } from '../store/appGroups';
import { appItem } from '../store/appList';
import { makerOf } from '../store/appMaker';
import { useBetas } from '../store/preferences';
import { AppCover } from '../ui/AppCover';
import { AppIcon } from '../ui/AppIcon';
import { MakerLine } from '../ui/AppMaker';
import { Body, Button, IconTile, Row, Title } from '../ui/kit';
import { t } from '../i18n';
import { About } from './AppSections';
import { NextStep } from './NextStep';

export function StoreScreen({ state, appId }: { state: AppState; appId: string }) {
  const betas = useBetas();
  const { car } = state;
  const item = appItem(appId, car, state.library, state.catalog, betas);
  const { entry } = item;
  return <ScrollView contentContainerStyle={styles.page}>
    <View style={styles.hero}>
      <AppIcon id={appId} name={item.name} artwork={item.artwork} localKey={item.iconKey} size={72} />
      <View style={styles.heroText}>
        <Title>{item.name}</Title>
        <MakerLine maker={makerOf(entry)} ours />
        {entry?.title && entry.title !== item.name ? <Body>{entry.title}</Body> : null}
        <Body muted>{t(`category.${categoryOf(item)}`)}</Body>
      </View>
    </View>
    <NextStep state={state} car={car} item={item} />
    {car && item.onCar ? <Button label={t('store.openInstalled')} kind="plain"
      onPress={() => state.go({ tab: 'apps', app: appId })} /> : null}
    <AppCover cover={entry?.cover} name={item.name} />
    <About item={item} />
    {item.held || entry ? <View>
      <Row icon={<IconTile name="refresh" />} title={t('versions.title')} detail={t('versions.detail')}
        onPress={() => state.go({ app: appId, carId: car?.id, section: 'versions' })} />
    </View> : null}
  </ScrollView>;
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 },
  hero: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  heroText: { flex: 1, gap: 2 },
});
