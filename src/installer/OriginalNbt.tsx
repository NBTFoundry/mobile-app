// SPDX-License-Identifier: MPL-2.0
/**
 * What the installer says once connected to an original NBT (beta): its notes (unit-specific apps, the
 * menu under Multimedia, what to test), the coding hint the core gives instead of reading the
 * coding (iDrive shows App Manager only when HU_NBT is coded for apps), and its next steps (pairing
 * over iDrive's own Wi-Fi or an Android USB cable; without the car screen, from the desktop
 * installer). Before Connect the unit is unknown: the wizard says only what holds for both.
 */
import { Linking, StyleSheet } from 'react-native';
import { t, type Key } from '../i18n';
import { Body, Button, Label, Panel, useColors, useStyles } from '../ui/kit';

const COMPATIBILITY = 'https://nbtfoundry.github.io/compatibility.html#original-nbt';

/** The Finish step's next steps on the original NBT. */
export const ORIGINAL_NEXT_STEPS: Key[] = ['installer.nextStep1', 'installer.nextStep2Original', 'installer.nextStep3'];

export function OriginalNotes() {
  return (
    <Panel>
      <Label>{t('installer.originalEyebrow')}</Label>
      <Body>{t('installer.originalBeta')}</Body>
      <Body muted>{t('installer.originalMenu')}</Body>
      <Button label={t('installer.originalTest')} kind="plain"
        onPress={() => void Linking.openURL(COMPATIBILITY).catch(() => undefined)} />
    </Panel>
  );
}

/** The coding hint, when the core gave it (`codingHint`). */
export function OriginalCoding({ warn = false }: { warn?: boolean }) {
  const styles = useStyles(makeStyles);
  return (
    <Panel style={warn ? styles.warn : undefined}>
      <Label>{t('installer.codingEyebrow')}</Label>
      <Body>{t('installer.codingOriginal')}</Body>
    </Panel>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  warn: { borderWidth: 1, borderColor: colors.warn },
});
