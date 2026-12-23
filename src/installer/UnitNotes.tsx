// SPDX-License-Identifier: MPL-2.0
/**
 * What the installer says once connected to an NBT or an EntryNav2 (both beta): its notes, the
 * coding hint the core gives instead of reading the coding (iDrive shows App Manager only when the
 * head unit is coded for apps), and its next steps. Before Connect the unit is unknown: the wizard
 * says what holds for NBT EVO, and what an EntryNav2 needs first.
 */
import { Linking, StyleSheet } from 'react-native';
import { t, type Key } from '../i18n';
import { ENTRYNAV2, ORIGINAL_NBT } from '../protocol/platform';
import { Body, Button, Label, Panel, useColors, useStyles } from '../ui/kit';

const COMPATIBILITY = 'https://nbtfoundry.github.io/compatibility.html';
const openCompatibility = (section: string) =>
  void Linking.openURL(`${COMPATIBILITY}#${section}`).catch(() => undefined);

export type UnitGuide = {
  /** Its section of the compatibility page. */
  section: string;
  eyebrow: Key; beta: Key; menu: Key; more: Key; coding: Key;
  doneRestarted: Key;
  /** The Finish step's next steps: pairing over iDrive's own Wi-Fi. */
  nextSteps: Key[];
  /** A last word on pairing. */
  pairing?: Key;
};

const GUIDES: Record<string, UnitGuide> = {
  [ORIGINAL_NBT]: {
    section: 'original-nbt',
    eyebrow: 'installer.originalEyebrow', beta: 'installer.originalBeta', menu: 'installer.originalMenu',
    more: 'installer.originalTest', coding: 'installer.codingOriginal',
    doneRestarted: 'installer.doneRestartedBodyOriginal',
    nextSteps: ['installer.nextStep1', 'installer.nextStep2Original', 'installer.nextStep3'],
    pairing: 'installer.pairOriginal',
  },
  [ENTRYNAV2]: {
    section: 'entrynav2',
    eyebrow: 'installer.entryNav2Eyebrow', beta: 'installer.entryNav2Beta', menu: 'installer.entryNav2Menu',
    more: 'installer.originalTest', coding: 'installer.codingEntryNav2',
    doneRestarted: 'installer.doneRestartedBody',
    nextSteps: ['installer.nextStep1', 'installer.nextStep2EntryNav2', 'installer.nextStep3'],
  },
};

/** A connected unit's guide; undefined for an NBT EVO, which has the wizard's own texts. */
export const unitGuide = (platform: string | undefined): UnitGuide | undefined =>
  platform === undefined ? undefined : GUIDES[platform];

export function UnitNotes({ guide }: { guide: UnitGuide }) {
  return (
    <Panel>
      <Label>{t(guide.eyebrow)}</Label>
      <Body>{t(guide.beta)}</Body>
      <Body muted>{t(guide.menu)}</Body>
      <Button label={t(guide.more)} kind="plain" onPress={() => openCompatibility(guide.section)} />
    </Panel>
  );
}

/** The coding hint, when the core gave it (`codingHint`). */
export function UnitCoding({ guide, warn = false }: { guide: UnitGuide; warn?: boolean }) {
  const styles = useStyles(makeStyles);
  return (
    <Panel style={warn ? styles.warn : undefined}>
      <Label>{t('installer.codingEyebrow')}</Label>
      <Body>{t(guide.coding)}</Body>
    </Panel>
  );
}

/** Before Connect: an EntryNav2's SSH is unlocked by a paid service, never by this app. */
export function EntryNav2Unlock() {
  return (
    <Panel>
      <Label>EntryNav2</Label>
      <Body muted>{t('installer.entryNav2Unlock')}</Body>
      <Button label={t('installer.entryNav2More')} kind="plain" onPress={() => openCompatibility('entrynav2')} />
    </Panel>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  warn: { borderWidth: 1, borderColor: colors.warn },
});
