// SPDX-License-Identifier: MPL-2.0
/**
 * The head unit's coding for apps (HU_NBT REMOTE_HMI, A4A, A4A_REMOTE_APPS), as the installer
 * core read it on Connect. Coding writes are off (`CODING_WRITES`, ./coding.ts): the panel says whether
 * the head unit is coded and, when not, how to code it with BimmerCode or E-Sys; a head unit the
 * installer coded before gets a note to check its coding, with Coding checked when the core can
 * remove it (`CODING_CHECKED`). With writes on it offers Code for apps when a value is off and
 * Restore coding while the core's backup exists. Each asks first.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { Coding } from '../../modules/car-install';
import { runTool } from './session';
import { Body, Button, Label, Panel, useColors, useStyles } from '../ui/kit';
import { t } from '../i18n';
import { CODING_CHECKED, codingView } from './coding';

export function CodingPanel({ coding, ready }: { coding: Coding; ready: boolean }) {
  const styles = useStyles(makeStyles);
  const [asking, setAsking] = useState<'code' | 'restore' | 'checked' | null>(null);
  if (!coding.known) return null;
  const view = codingView(coding);
  if (asking === 'checked' && view.dismiss) {
    return (
      <Panel style={styles.ask}>
        <Label plain>{t('installer.checkedQuestion')}</Label>
        <Body>{t('installer.checkedBody')}</Body>
        <View style={styles.buttons}>
          <Button label={t('common.cancel')} kind="plain" onPress={() => setAsking(null)} />
          <Button label={t('installer.codingChecked')} disabled={!ready}
            onPress={() => { setAsking(null); runTool(CODING_CHECKED); }} />
        </View>
      </Panel>
    );
  }
  if (asking && asking !== 'checked' && (view.code || view.restore)) {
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
      <Body>{t(view.status)}</Body>
      {view.changed ? (
        <Panel style={styles.ask}>
          <Body>{t('installer.codingChanged')}</Body>
          {view.dismiss ? (
            <View style={styles.buttons}>
              <Button label={t('installer.codingCheckedAsk')} kind="plain" disabled={!ready} onPress={() => setAsking('checked')} />
            </View>
          ) : null}
        </Panel>
      ) : null}
      {view.code || view.restore ? (
        <View style={styles.buttons}>
          {view.code ? <Button label={t('installer.codeForApps')} disabled={!ready} onPress={() => setAsking('code')} /> : null}
          {view.restore ? (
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
