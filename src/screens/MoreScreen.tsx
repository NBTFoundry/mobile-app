// SPDX-License-Identifier: MPL-2.0
/** What is set once, what stays on this phone, and About. */
import { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import type { AppState } from '../App';
import { useActivities } from '../store/activity';
import { useHomeAssistant } from '../store/homeAssistant';
import { chooseCrashReports } from '../crash/upload';
import { chooseDiagnostics } from '../store/diagnostics';
import { APPEARANCES, THEME_CHOICES, chooseAppearance, chooseAutoConnect, chooseBetas, chooseTheme, usePreferences,
  type Appearance, type ThemeChoice } from '../store/preferences';
import { ChoiceRow } from '../ui/ChoiceRow';
import { Body, IconTile, Row, Section, Title, Toggle, formatSize } from '../ui/kit';
import { LanguageRow } from '../ui/LanguageRow';
import { t, tn, type Key } from '../i18n';
import { AboutCard } from './AboutCard';
import { BetaOptIn } from './BetaOptIn';
import { installerAvailable } from '../../modules/car-install';

const APPEARANCE_KEYS: Record<Appearance, Key> = { auto: 'appearance.auto', light: 'appearance.light', dark: 'appearance.dark' };
/** The makes keep their names in every language. */
const THEME_NAMES: Record<Exclude<ThemeChoice, 'car'>, string> = { bmw: 'BMW', mini: 'MINI', supra: 'Supra' };

export function MoreScreen({ state }: { state: AppState }) {
  const { appearance, theme, betas, diagnostics, crashReports, autoConnect } = usePreferences();
  // On unless the user turned them off.
  const sharing = diagnostics !== false;
  const sendingCrashes = crashReports !== false;
  const [saveFailed, setSaveFailed] = useState(false);
  const [askingBetas, setAskingBetas] = useState(false);
  /** On asks first; off at once. */
  const setBetas = (on: boolean) => (on ? setAskingBetas(true) : void chooseBetas(false));
  const chooseSending = (on: boolean) => {
    void chooseCrashReports(on).then(() => setSaveFailed(false), () => setSaveFailed(true));
  };
  const forward = useHomeAssistant();
  const latest = useActivities()[0];
  const stored = state.library.reduce((sum, entry) => sum + entry.size, 0);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <Title>{t('more.title')}</Title>
      <Section title={t('more.settings')}>
        <LanguageRow />
        <ChoiceRow icon={<IconTile small name="moon" />} title={t('appearance.title')} choices={APPEARANCES} chosen={appearance}
          name={choice => t(APPEARANCE_KEYS[choice])} onChoose={choice => void chooseAppearance(choice)} />
        <ChoiceRow icon={<IconTile small name="theme" />} title={t('theme.title')} choices={THEME_CHOICES} chosen={theme}
          hint={t('theme.hint')} name={choice => (choice === 'car' ? t('theme.car') : THEME_NAMES[choice])}
          onChoose={choice => void chooseTheme(choice)} />
        <Row compact icon={<IconTile small name="flask" />} title={t('more.betas')} detail={betas ? t('store.betasOn') : undefined}
          onPress={() => setBetas(!betas)}
          right={<Toggle on={betas} label={t('more.betas')} onChange={setBetas} />} />
        <Row compact icon={<IconTile small name="chart" />} title={t('diag.title')} detail={t('diag.detail')}
          onPress={() => void chooseDiagnostics(!sharing)}
          right={<Toggle on={sharing} label={t('diag.title')} onChange={on => void chooseDiagnostics(on)} />} />
        <Row compact icon={<IconTile small name="alert" />} title={t('crashUpload.title')} detail={t('crashUpload.detail')}
          onPress={() => chooseSending(!sendingCrashes)}
          right={<Toggle on={sendingCrashes} label={t('crashUpload.title')} onChange={on => chooseSending(on)} />} />
        <Row compact icon={<IconTile small name="home" />} title={t('more.ha')} detail={t('more.haDetail')}
          value={forward.on ? t('more.haOn') : undefined} onPress={() => state.go({ page: 'homeAssistant' })} />
        {saveFailed && <Body>{t('error.storage')}</Body>}
      </Section>
      <Section title={t('start.title')}>
        <Row compact icon={<IconTile small name="car" />} title={t('start.connect')} detail={t('start.connectDetail')}
          onPress={() => void chooseAutoConnect(!autoConnect)}
          right={<Toggle on={autoConnect} label={t('start.connect')} onChange={on => void chooseAutoConnect(on)} />} />
      </Section>
      <Section title={t('more.phone')}>
        <Row compact icon={<IconTile small name="activity" />} title={t('activity.title')} value={latest?.title}
          onPress={() => state.go({ page: 'activity' })} />
        <Row compact icon={<IconTile small name="download" />} title={t('library.title')}
          value={state.library.length ? tn('more.packages', state.library.length, { size: formatSize(stored) }) : undefined}
          onPress={() => state.go({ page: 'downloads' })} />
        <Row compact icon={<IconTile small name="cars" />} title={t('cars.title')} value={state.car?.name}
          onPress={() => state.go({ page: 'cars' })} />
        {installerAvailable ? (
          <Row compact icon={<IconTile small name="plug" />} title={t('common.installNbt')}
            onPress={() => state.go({ page: 'installer' })} />
        ) : null}
      </Section>
      <Section title={t('more.help')}>
        <Row compact icon={<IconTile small name="pen" />} title={t('report.title')} detail={t('report.rowDetail')}
          onPress={() => state.go({ page: 'report' })} />
      </Section>
      <Section title={t('more.about')}>
        <AboutCard state={state} />
      </Section>
      {askingBetas ? <BetaOptIn onClose={() => setAskingBetas(false)} /> : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 },
});
