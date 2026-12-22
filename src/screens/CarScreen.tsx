// SPDX-License-Identifier: MPL-2.0
/** The selected car: its link, its NBT Manager, its health (what was read last) and its tools.
 * The applications are on the Apps tab. Connections begin with a user action. */
import { useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AppState } from '../App';
import { useConnection, useHttpActivity } from '../car/connection';
import { usbAvailable } from '../car/usbPairing';
import { refreshApps } from '../car/operations';
import { capture } from '../capture';
import { appItem } from '../store/appList';
import { carPlatform } from '../protocol/platform';
import { listsNewest } from '../store/catalog';
import { useBetas } from '../store/preferences';
import { AppIcon } from '../ui/AppIcon';
import { CarHero } from '../ui/CarHero';
import { Icon } from '../ui/icons';
import { Body, Button, Heading, IconTile, Label, Panel, Row, Section, Strong, Title, useColors, useStyles } from '../ui/kit';
import type { LinkState } from '../ui/motion';
import { formatWhen, t, tn } from '../i18n';
import { CarDetails } from './CarsScreen';
import { installerAvailable } from '../../modules/car-install';

export function CarScreen({ state }: { state: AppState }) {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  const { car } = state;
  const connection = useConnection();
  const http = useHttpActivity();
  const betas = useBetas();
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);
  const [opened] = useState(() => Date.now());
  if (!car) return (
    <ScrollView contentContainerStyle={styles.page}>
      <View>
        <Label>{t('car.setupEyebrow')}</Label>
        <Title>{t('car.title')}</Title>
      </View>
      <Panel style={styles.heroPanel}>
        <CarHero state="off" />
        <Heading center>{t('car.welcome')}</Heading>
        <Body muted center>{t(installerAvailable ? 'car.setupIntro' : 'car.setupIntroNoInstaller')}</Body>
      </Panel>
      {installerAvailable ? (
        <Panel>
          <View style={styles.cardHeader}>
            <IconTile name="plug" />
            <View style={styles.cardTitle}>
              <Label>{t('car.stepInstall')}</Label>
              <Strong>{t('installer.title')}</Strong>
            </View>
          </View>
          <Body muted>{t(Platform.OS === 'ios' ? 'car.installDetailIos' : 'car.installDetail')}</Body>
          <Button label={t('car.startInstall')} onPress={() => state.go({ page: 'installer' })} />
        </Panel>
      ) : null}
      <Panel>
        <View style={styles.cardHeader}>
          <IconTile name="qr" />
          <View style={styles.cardTitle}>
            <Label>{t('car.stepPair')}</Label>
            <Strong>{t('common.pairCar')}</Strong>
          </View>
        </View>
        <Body muted>{t(usbAvailable() ? 'car.pairDetailUsb' : 'car.pairDetail')}</Body>
        <Button label={t('common.pairCar')} kind={installerAvailable ? 'secondary' : 'primary'} onPress={() => state.go({ page: 'pairing' })} />
      </Panel>
      {__DEV__ ? <Row title={t('car.development')} onPress={() => state.go({ page: 'cars' })} /> : null}
    </ScrollView>
  );
  const refresh = async () => {
    setRefreshing(true);
    setFailed(false);
    const updated = await refreshApps(car);
    if (updated) state.updateCar(updated);
    else setFailed(true);
    setRefreshing(false);
  };
  const ours = connection.carId === car.id;
  const connected = !!car.desk || (ours && connection.state === 'connected');
  const joining = (ours && connection.state === 'joining') || (refreshing && !connected);
  const link: LinkState = joining ? 'busy' : connected ? 'on' : 'off';
  const requesting = (http.active && http.carId === car.id) || (refreshing && connected);
  const status = car.connection === 'usb' && !connected ? t('usb.connect') : car.desk && !capture ? t('car.desk') : link === 'busy' ? t('common.connecting') : link === 'on' ? t('car.connected')
    : ours && connection.problem ? connection.problem : t('car.notConnected');
  const manager = appItem('manager', car, state.library, state.catalog, betas);
  const { selfTest, crashes } = car.health ?? {};
  const actionLabel = t(car.apps === undefined ? 'car.readApps' : 'car.refresh');
  const statusLine = car.appsSeenAt ? `${status} · ${t('car.readAt', { time: formatWhen(car.appsSeenAt) })}` : status;
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Pressable accessibilityRole="button" accessibilityHint={t('car.switch')} onPress={() => state.go({ page: 'cars' })}>
        <Label>{t('car.title')}</Label>
        <View style={styles.name}><Title>{car.name}</Title><Text style={styles.caret}>▾</Text></View>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={`${actionLabel}. ${statusLine}`}
        accessibilityState={{ disabled: refreshing, busy: refreshing }} disabled={refreshing}
        onPress={() => void refresh()}
        style={({ pressed }) => [styles.heroCard, pressed && styles.heroPressed]}>
        <CarHero state={link} requesting={requesting} />
        <View style={styles.heroFooter}>
          <Text style={[styles.statusText, link === 'busy' && styles.statusBusy]}>{statusLine}</Text>
          <View style={[styles.heroAction, refreshing && styles.heroActionBusy]}>
            <Icon name="refresh" size={14} color={colors.accent} />
            <Text style={styles.heroActionText}>{actionLabel}</Text>
          </View>
        </View>
      </Pressable>
      {((failed || ours && connection.problem) && car.connection !== 'usb' && !car.desk)
        ? <Body muted>{t(usbAvailable() ? 'cars.wifiUsbHint' : 'cars.wifiHint')}</Body> : null}
      {failed ? <Row title={t('car.readFailed')} detail={t('car.readFailedDetail')} onPress={() => state.go({ page: 'activity' })} /> : null}
      <Row icon={<AppIcon id="manager" />} title={manager.name} detail={manager.installed?.version}
        tag={manager.step !== 'none' ? t('car.updateAvailable') : listsNewest(state.catalog, 'manager', opened, carPlatform(car)) && manager.installed
          ? t('common.upToDate') : undefined}
        tagColor={manager.step !== 'none' ? colors.accent : colors.ok} onPress={() => state.go({ app: 'manager' })} />
      <Section title={t('car.health')}>
        <Row icon={<IconTile name="check" />} title={t('selfTest.title')} onPress={() => state.go({ tool: 'selfTest' })}
          detail={!selfTest ? undefined : selfTest.failed ? tn('selfTest.lastFailed', selfTest.failed, { time: formatWhen(selfTest.time) })
            : t('selfTest.lastOk', { time: formatWhen(selfTest.time) })} />
        <Row icon={<IconTile name="alert" />} title={t('crash.title')} onPress={() => state.go({ tool: 'crashes' })}
          detail={!crashes ? undefined : crashes.count ? tn('crash.count', crashes.count) : t('car.noCrashes')} />
        <Row icon={<IconTile name="logs" />} title={t('car.logs')} detail="iDrive, NBT Manager" onPress={() => state.go({ tool: 'logs' })} />
      </Section>
      <Section title={t('car.tools')}>
        <Row icon={<IconTile name="key" />} title={t('keys.title')} onPress={() => state.go({ page: 'keys' })} />
        {installerAvailable ? (
          <Row icon={<IconTile name="plug" />} title={t('common.installNbt')} detail={t('car.installShort')}
            onPress={() => state.go({ page: 'installer' })} />
        ) : null}
        <Row icon={<IconTile name="pen" />} title={t('car.rename')} onPress={() => setEditing(true)} />
      </Section>
      {editing ? <CarDetails car={car} state={state} onDone={() => setEditing(false)} /> : null}
    </ScrollView>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 },
  heroPanel: { paddingVertical: 14, paddingHorizontal: 16, gap: 8, alignItems: 'center' },
  heroCard: {
    backgroundColor: colors.panel, borderRadius: colors.card, borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line, paddingVertical: 14, paddingHorizontal: 16, gap: 8, alignItems: 'center',
  },
  heroPressed: { opacity: 0.75 },
  heroFooter: { alignItems: 'center', gap: 4 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardTitle: { flex: 1, gap: 2 },
  name: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  caret: { color: colors.muted, fontSize: 16 },
  statusText: { color: colors.muted, fontSize: 13, textAlign: 'center' },
  statusBusy: { color: colors.text },
  heroAction: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  heroActionBusy: { opacity: 0.35 },
  heroActionText: { color: colors.accent, fontSize: 14, fontWeight: '600', textAlign: 'center' },
});
