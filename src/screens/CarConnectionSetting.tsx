// SPDX-License-Identifier: MPL-2.0
/** A saved car's preferred transport. Setup is explicit and retains its existing pairing. */
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import type { AppState } from '../App';
import { stopFollowing } from '../car/operations';
import { switchConnection } from '../car/switchConnection';
import { usbAvailable } from '../car/usbPairing';
import { parseWifiCode, type WifiCode } from '../protocol/wifiCode';
import { savedConnection, type CarRecord } from '../store/cars';
import { useActivities } from '../store/activity';
import { ChoiceRow } from '../ui/ChoiceRow';
import { Dialog } from '../ui/Dialog';
import { Body, Busy, Button } from '../ui/kit';
import { t } from '../i18n';

export function CarConnectionSetting({ car, state }: { car: CarRecord; state: AppState }) {
  const [method, setMethod] = useState<'usb' | 'wifi'>();
  const chosen = car.connection === 'usb' ? 'usb' : 'wifi';
  return <>
    {!car.desk ? <ChoiceRow title={t('cars.connection')} choices={usbAvailable() ? ['usb', 'wifi'] : ['wifi']}
      chosen={chosen} name={mode => t(mode === 'usb' ? 'cars.usb' : 'usb.wifi')}
      onChoose={mode => { if (mode !== chosen) setMethod(mode); }} /> : <Body>{t('car.desk')}</Body>}
    {method ? <ConnectionSetup car={car} method={method} state={state} onClose={() => setMethod(undefined)} /> : null}
  </>;
}

function ConnectionSetup({ car, method, state, onClose }: {
  car: CarRecord; method: 'usb' | 'wifi'; state: AppState; onClose: () => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [activityId, setActivityId] = useState<number>();
  const [problem, setProblem] = useState<string>();
  const scanning = useRef(false);
  const activity = useActivities().find(a => a.id === activityId);
  useEffect(() => () => { if (activityId !== undefined) stopFollowing(activityId); }, [activityId]);
  const running = activity?.phase === 'running';
  const needsCode = method === 'wifi' && !savedConnection(car, 'wifi');
  const close = () => { if (running && activity) stopFollowing(activity.id); onClose(); };
  const change = (wifi?: WifiCode) => {
    scanning.current = true;
    setProblem(undefined);
    void switchConnection(car, method, wifi, setActivityId).then(async updated => {
      await state.reloadCars();
      if (updated) onClose();
    });
  };
  const scan = (raw: string) => {
    if (scanning.current) return;
    try { change(parseWifiCode(raw)); }
    catch { setProblem(t('pair.notCode')); }
  };
  return <Dialog title={t('cars.connection')} onClose={close}>
    <Body>{t(method === 'usb' ? 'cars.useUsb' : needsCode ? 'cars.addWifi' : 'cars.useWifi')}</Body>
    <Body muted>{t('cars.samePairing')}</Body>
    {activity ? <>
      {running ? <Busy text={activity.detail} /> : <Body>{activity.detail}</Body>}
      {!running && method === 'wifi' ? <Body muted>{t(usbAvailable() ? 'cars.wifiUsbHint' : 'cars.wifiHint')}</Body> : null}
      {!running ? <Button label={t('companion.retry')} onPress={() => {
        setActivityId(undefined); scanning.current = false;
      }} /> : null}
    </> : needsCode ? <>
      {!permission?.granted ? <>
        <Body muted>{t('pair.cameraWhy')}</Body>
        {permission?.canAskAgain === false
          ? <Button label={t('pair.openSettings')} onPress={() => void Linking.openSettings()} />
          : <Button label={t('pair.allowCamera')} onPress={() => void requestPermission()} />}
      </> : <View style={styles.camera}>
        <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
          onBarcodeScanned={result => scan(result.raw ?? result.data)} />
      </View>}
      {problem ? <Body>{problem}</Body> : null}
    </> : <Button label={t('cars.connectUsing', { method: t(method === 'usb' ? 'cars.usb' : 'usb.wifi') })}
      onPress={() => change()} />}
    <Button label={t('common.cancel')} kind="plain" onPress={close} />
  </Dialog>;
}
const styles = StyleSheet.create({ camera: { height: 260, overflow: 'hidden', borderRadius: 12 } });
