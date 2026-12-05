// SPDX-License-Identifier: MPL-2.0
/** Scan the car's Wi-Fi code (or take one another app handed over), join, propose this phone;
 * the driver confirms the code on the car. */
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AppState } from '../App';
import { pairCar, stopFollowing } from '../car/operations';
import { pairUsbCar, usbAvailable } from '../car/usbPairing';
import { parseWifiCode, type WifiCode } from '../protocol/wifiCode';
import { useActivities } from '../store/activity';
import { Body, Busy, Button, Panel, Title, useColors, useStyles } from '../ui/kit';
import { Lottie } from '../ui/Lottie';
import { t } from '../i18n';

export function PairScreen({ state, code }: { state: AppState; code?: WifiCode }) {
  const styles = useStyles(makeStyles);
  const [method, setMethod] = useState<'usb' | 'wifi' | undefined>(code ? 'wifi' : undefined);
  const [activityId, setActivityId] = useState<number>();
  const activity = useActivities().find(a => a.id === activityId);
  if (method === 'wifi') return <WifiPairScreen state={state} code={code} />;
  if (method === 'usb') return <ScrollView contentContainerStyle={styles.page}>
    <Title>{t('pair.title')}</Title>
    <Body>{t('usb.howTo')}</Body>
    {activity?.phase === 'running' ? <Busy text={activity.detail} /> : <Body>{activity?.detail}</Body>}
    {activity?.phase === 'running'
      ? <Button label={t('pair.stopWaiting')} kind="plain" onPress={() => { stopFollowing(activity.id); }} />
      : <Button label={t('common.back')} onPress={() => { setMethod(undefined); setActivityId(undefined); }} />}
    {activity?.phase === 'done' ? <Button label={t('pair.showApps')} onPress={() => state.go({ tab: 'apps' })} /> : null}
  </ScrollView>;
  return <ScrollView contentContainerStyle={styles.page}>
    <Title>{t('common.pairCar')}</Title>
    <Body>{t('usb.choose')}</Body>
    {usbAvailable() ? <Button label={t('usb.pair')} onPress={() => {
      setMethod('usb');
      void pairUsbCar(setActivityId).then(car => state.reloadCars(car?.id));
    }} /> : null}
    <Button label={t('usb.wifi')} onPress={() => setMethod('wifi')} />
  </ScrollView>;
}

function WifiPairScreen({ state, code }: { state: AppState; code?: WifiCode }) {
  const styles = useStyles(makeStyles);
  const [permission, requestPermission] = useCameraPermissions();
  const [activityId, setActivityId] = useState<number>();
  const [problem, setProblem] = useState<string>();
  const scanned = useRef(false);
  const [offered, setOffered] = useState(code);
  const activities = useActivities();
  const activity = activities.find(a => a.id === activityId);

  const pair = (wifi: WifiCode) => {
    scanned.current = true;
    setProblem(undefined);
    void pairCar(wifi, undefined, setActivityId).then(car => state.reloadCars(car?.id));
  };
  const onCode = (data: string) => {
    if (scanned.current) return;
    let wifi;
    try {
      wifi = parseWifiCode(data);
    } catch {
      setProblem(t('pair.notCode'));
      return;
    }
    pair(wifi);
  };

  if (activity) {
    return (
      <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
        <Title>{t('pair.title')}</Title>
        {activity.digits && activity.phase === 'running' ? (
          <Panel>
            <View style={styles.picture}><Lottie name="confirm" size={104} /></View>
            <Body>{t('pair.confirmIf')}</Body>
            <Text style={styles.digits} accessibilityLabel={t('pair.code', { digits: activity.digits.split('').join(' ') })}>
              {`${activity.digits.slice(0, 3)} ${activity.digits.slice(3)}`}
            </Text>
          </Panel>
        ) : null}
        {activity.phase === 'running' ? <Busy text={activity.detail} /> : <View style={styles.result}>
          <Lottie name={activity.phase === 'done' ? 'done' : 'failed'} size={40} />
          <View style={{ flex: 1 }}><Body>{activity.detail}</Body></View>
        </View>}
        {activity.phase === 'running' && activity.digits
          ? <Button label={t('pair.stopWaiting')} kind="plain" onPress={() => stopFollowing(activity.id)} /> : null}
        {activity.phase === 'done'
          ? <Button label={t('pair.showApps')} onPress={() => state.go({ tab: 'apps' })} /> : null}
        {activity.phase !== 'running' && activity.phase !== 'done'
          ? <Button label={t('pair.scanAgain')} onPress={() => {
            scanned.current = false;
            setActivityId(undefined);
          }} /> : null}

      </ScrollView>
    );
  }

  if (offered) {
    return (
      <ScrollView contentContainerStyle={styles.page}>
        <Title>{t('common.pairCar')}</Title>
        <Panel>
          <Body>{t('pair.handedOver', { ssid: offered.ssid })}</Body>
          <Button label={t('pair.useCode', { ssid: offered.ssid })} onPress={() => pair(offered)} />
        </Panel>
        <Button label={t('pair.scanInstead')} kind="plain" onPress={() => setOffered(undefined)} />
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Title>{t('common.pairCar')}</Title>
      <Body muted>{t('pair.howTo')}</Body>
      {!permission?.granted ? (
        <Panel>
          <Body muted>{t('pair.cameraWhy')}</Body>
          {permission?.canAskAgain === false
            ? <Button label={t('pair.openSettings')} onPress={() => void Linking.openSettings()} />
            : <Button label={t('pair.allowCamera')} onPress={() => void requestPermission()} />}
        </Panel>
      ) : (
        <View style={styles.camera}>
          <CameraView style={StyleSheet.absoluteFill} facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            // `data` is ML Kit's display value, which for a Wi-Fi code is only the network
            // name; `raw` holds the encoded `WIFI:` text.
            onBarcodeScanned={result => onCode(result.raw ?? result.data)} />
        </View>
      )}
      {problem ? <Body>{problem}</Body> : null}

    </ScrollView>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 },
  picture: { alignItems: 'center' },
  result: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  camera: { flex: 1, minHeight: 280, borderRadius: Math.min(colors.card, 12), overflow: 'hidden', backgroundColor: colors.panel },
  digits: { color: colors.text, fontSize: 48, fontWeight: '700', letterSpacing: 6, textAlign: 'center',
    fontVariant: ['tabular-nums'] },
});
