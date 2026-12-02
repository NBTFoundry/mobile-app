// SPDX-License-Identifier: MPL-2.0
/**
 * The head unit's coding for apps (HU_NBT REMOTE_HMI, A4A, A4A_REMOTE_APPS),
 * as the installer core read it on Connect: Code for apps when a value is off,
 * Restore coding while the core's backup exists. Each asks first; the core
 * saves the values found, writes, reads them back and asks for the restart.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { Coding } from '../../modules/car-install';
import { runTool } from './session';
import { Body, Button, Label, Panel, useColors, useStyles } from '../ui/kit';
import { t } from '../i18n';

export function CodingPanel({ coding, ready }: { coding: Coding; ready: boolean }) {
  const styles = useStyles(makeStyles);
  const [asking, setAsking] = useState<'code' | 'restore' | null>(null);
  if (!coding.known) return null;
  const status = coding.coded ? 'installer.codingOn' : coding.codable ? 'installer.codingOff' : 'installer.codingManual';
  if (asking) {
    const code = asking === 'code';
    return (
      <Panel style={styles.ask}>
        <Label plain>{t(code ? 'installer.codeQuestion' : 'installer.restoreQuestion')}</Label>
        <Body>{t(code ? 'installer.codeBody' : 'installer.restoreBody')}</Body>
        <View style={styles.buttons}>
          <Button label={t('common.cancel')} kind="plain" onPress={() => setAsking(null)} />
          <Button label={t(code ? 'installer.code' : 'installer.restore')} disabled={!ready}
            onPress={() => { setAsking(null); runTool(code ? 'codeForApps' : 'restoreCoding'); }} />
        </View>
      </Panel>
    );
  }
  return (
    <View style={styles.row}>
      <Body>{t(status)}</Body>
      {coding.codable || coding.restorable ? (
        <View style={styles.buttons}>
          {coding.codable ? <Button label={t('installer.codeForApps')} disabled={!ready} onPress={() => setAsking('code')} /> : null}
          {coding.restorable ? (
            <Button label={t('installer.restoreCoding')} kind="plain" disabled={!ready} onPress={() => setAsking('restore')} />
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  row: { gap: 10 },
  buttons: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  ask: { borderWidth: 1, borderColor: colors.warn },
});
