// SPDX-License-Identifier: MPL-2.0
/**
 * The original NBT's display test, after the read-only run (`displayTest`) found a window
 * configuration: the test picture on the car screen, asked first (red, then a moving gradient,
 * about 10 s, then iDrive's screen again), and what the driver saw of it, which goes into the
 * next Collect everything (`displaySeen`).
 */
import { StyleSheet, View } from 'react-native';
import { dismissDisplay, runTool } from './session';
import { Body, Button, Label, Panel, useColors, useStyles } from '../ui/kit';
import { t } from '../i18n';

export function DisplayPanel({ display, ready }: { display?: 'picture' | 'seen'; ready: boolean }) {
  const styles = useStyles(makeStyles);
  if (display === 'picture') {
    return (
      <Panel style={styles.warn}>
        <Label plain>{t('installer.pictureQuestion')}</Label>
        <Body>{t('installer.pictureBody')}</Body>
        <Body muted>{t('installer.pictureRisk')}</Body>
        <View style={styles.buttons}>
          <Button label={t('installer.pictureNotNow')} kind="plain" onPress={dismissDisplay} />
          <Button label={t('installer.pictureShow')} disabled={!ready} onPress={() => runTool('displayPicture')} />
        </View>
      </Panel>
    );
  }
  if (display === 'seen') {
    return (
      <Panel>
        <Label plain>{t('installer.pictureSeen')}</Label>
        <View style={styles.buttons}>
          <Button label={t('installer.pictureSeenYes')} disabled={!ready} onPress={() => runTool('displaySeen', 'yes')} />
          <Button label={t('installer.pictureSeenRed')} kind="secondary" disabled={!ready} onPress={() => runTool('displaySeen', 'red')} />
          <Button label={t('installer.pictureSeenNo')} kind="secondary" disabled={!ready} onPress={() => runTool('displaySeen', 'no')} />
        </View>
      </Panel>
    );
  }
  return null;
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  buttons: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
  warn: { borderWidth: 1, borderColor: colors.warn },
});
