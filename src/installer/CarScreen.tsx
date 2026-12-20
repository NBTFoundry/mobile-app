// SPDX-License-Identifier: MPL-2.0
/**
 * The original NBT's car screen switch, in the tools: whether NBT Manager uses the car screen, as
 * the installer program read it after Connect or after a switch. A switch applies at the manager's
 * next start, so the program also asks for a restart. Unread (an older manager, or not checked yet):
 * Check, whose outcome is in the log.
 */
import { StyleSheet, View } from 'react-native';
import { runTool } from './session';
import type { CarScreen as Screen } from './state';
import { Body, Button, Label } from '../ui/kit';
import { t, type Key } from '../i18n';

const SAID: Record<Screen['state'], Key> = {
  on: 'tools.carScreenOn', off: 'tools.carScreenOff', trying: 'tools.carScreenTrying', failed: 'tools.carScreenFailed',
};

export function CarScreen({ screen, ready }: { screen?: Screen; ready: boolean }) {
  const turnOn = <Button label={t('tools.carScreenTurnOn')} kind="plain" disabled={!ready} onPress={() => runTool('screenOn')} />;
  const turnOff = <Button label={t('tools.carScreenTurnOff')} kind="plain" disabled={!ready} onPress={() => runTool('screenOff')} />;
  return <>
    <Label>{t('tools.carScreen')}</Label>
    <Body>{t(screen ? SAID[screen.state] : 'tools.carScreenUnknown')}</Body>
    {screen?.version ? <Body muted>{t('tools.carScreenVersion', { version: screen.version })}</Body> : null}
    <View style={styles.buttons}>
      {!screen ? <Button label={t('tools.carScreenCheck')} kind="plain" disabled={!ready} onPress={() => runTool('screenStatus')} /> : null}
      {screen?.state === 'failed' ? (
        <Button label={t('tools.carScreenRetry')} kind="plain" disabled={!ready} onPress={() => runTool('screenRetry')} />
      ) : null}
      {!screen || screen.state === 'off' ? turnOn : null}
      {screen?.state !== 'off' ? turnOff : null}
    </View>
    <Body muted>{t('tools.carScreenBody')}</Body>
  </>;
}

const styles = StyleSheet.create({ buttons: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' } });
