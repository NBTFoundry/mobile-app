// SPDX-License-Identifier: MPL-2.0
/**
 * Third-party iDrive plugins and companion installs detected on the head unit
 * on Connect and after removal, with per-item confirmation before deleting.
 */
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ThirdPartyItem, ThirdPartyStatus } from '../../modules/car-install';
import { runTool } from './session';
import { Body, Button, Label, Panel, Strong, useColors, useStyles } from '../ui/kit';
import { t } from '../i18n';

function itemIdsText(item: ThirdPartyItem): string | null {
  const parts: string[] = [];
  if (item.connectorIds.length > 0) {
    parts.push(t('installer.thirdPartyConnector', { ids: item.connectorIds.join(', ') }));
  }
  if (item.focusIds.length > 0) {
    parts.push(t('installer.thirdPartyFocus', { ids: item.focusIds.join(', ') }));
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export function ThirdPartyPanel({ thirdParty, ready }: { thirdParty: ThirdPartyStatus; ready: boolean }) {
  const styles = useStyles(makeStyles);
  const [asking, setAsking] = useState<ThirdPartyItem | null>(null);
  if (!thirdParty.known || thirdParty.items.length === 0) return null;

  if (asking) {
    return (
      <Panel style={styles.ask}>
        <Label plain>{t('installer.thirdPartyQuestion', { name: asking.name })}</Label>
        <Body>{t('installer.thirdPartyRemoveBody', { paths: asking.paths.join('\n') })}</Body>
        {asking.needsRestart ? <Body muted>{t('installer.thirdPartyRestartNote')}</Body> : null}
        <View style={styles.buttons}>
          <Button label={t('common.cancel')} kind="plain" onPress={() => setAsking(null)} />
          <Button
            label={t('installer.thirdPartyConfirm')}
            kind="danger"
            disabled={!ready}
            onPress={() => {
              const target = asking;
              setAsking(null);
              runTool('removeThirdParty', target.id);
            }}
          />
        </View>
      </Panel>
    );
  }

  return (
    <View style={styles.list}>
      {thirdParty.items.map(item => {
        const ids = itemIdsText(item);
        return (
          <View key={item.id} style={styles.item}>
            <Strong>{item.name}</Strong>
            {ids ? <Body muted>{ids}</Body> : null}
            {item.idConflict ? <Text style={styles.warn}>{t('installer.thirdPartyIdConflict')}</Text> : null}
            {!item.idConflict && item.runtimeConflict ? (
              <Text style={styles.warn}>
                {t(item.stopAgent ? 'installer.thirdPartyNbtappConflict' : 'installer.thirdPartyAaConflict')}
              </Text>
            ) : null}
            {item.paths.length > 0 ? <Body muted>{item.paths.join('\n')}</Body> : null}
            {item.removable ? (
              <View style={styles.buttons}>
                <Button
                  label={t('installer.thirdPartyRemove')}
                  kind="plain"
                  disabled={!ready}
                  onPress={() => setAsking(item)}
                />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  list: { gap: 14 },
  item: { gap: 4 },
  buttons: { flexDirection: 'row', gap: 10, flexWrap: 'wrap', marginTop: 4 },
  ask: { borderWidth: 1, borderColor: colors.warn },
  warn: { color: colors.warn, fontSize: 16, lineHeight: 23 },
});
