// SPDX-License-Identifier: MPL-2.0
/**
 * Steps 4–5 of the guided installer wizard: Install/Update & Coding once connected to QNX,
 * and Finish (head-unit restart, post-install iDrive pairing guidance, or retry).
 */
import { StyleSheet, Text, View } from 'react-native';
import { t } from '../i18n';
import { Body, Button, Label, Panel, Progress, Strong, Title, useColors, useStyles } from '../ui/kit';
import { Lottie } from '../ui/Lottie';
import { LinkDot } from '../ui/motion';
import { CodingPanel } from './CodingPanel';
import { FetchedLogs } from './LogPanel';
import type { InstallRelease } from './release';
import { askRestart, bundled, disconnect, dismissRestart, install, runTool, update } from './session';
import { overall, type InstallerState } from './state';
import { ToolsPanel } from './ToolsPanel';
import { Checklist } from './WizardChrome';

export function InstallStep({
  state, built, release, onOpenLogs,
}: {
  state: InstallerState;
  built: ReturnType<typeof bundled>;
  release: InstallRelease;
  onOpenLogs: () => void;
}) {
  const styles = useStyles(makeStyles);
  const bar = overall(state);
  const ready = state.connected && state.target && !state.busy;
  const usable = ready && release.available;

  if (state.busy) {
    return (
      <View style={styles.step}>
        <View style={styles.hero}>
          <Lottie key={bar ? 'transfer' : 'working'} name={bar ? 'transfer' : 'working'} size={116} />
        </View>
        <View style={styles.lead}>
          <Title>{t('installer.workingTitle')}</Title>
          <Body muted>{bar?.text ?? t('installer.working')}</Body>
        </View>
        {bar ? (
          <View style={styles.progressBox}>
            <Progress value={bar.value} />
            <Body muted>{`${Math.round(bar.value * 100)}%`}</Body>
          </View>
        ) : null}
        <Body muted>{t('installer.keepIgnition')}</Body>
      </View>
    );
  }

  return (
    <View style={styles.step}>
      <View style={styles.statusStrip}>
        <View style={styles.statusLeft}>
          <LinkDot state="on" />
          <Text style={styles.statusText}>{t('installer.connectedToCar')}</Text>
        </View>
        <Button label={t('installer.disconnect')} kind="plain" onPress={disconnect} />
      </View>
      <View style={styles.hero}><Lottie name="transfer" size={96} /></View>
      <Title>{t('installer.stepInstallTitle')}</Title>

      {state.lastOutcome && !state.lastOutcome.ok ? (
        <Panel>
          <View style={styles.inline}>
            <Lottie name="failed" size={32} />
            <View style={styles.flex}><Body>{state.result}</Body></View>
          </View>
          <Button label={t('installer.openDebugLog')} kind="plain" onPress={onOpenLogs} />
        </Panel>
      ) : null}
      {state.lastOutcome?.kind === 'tool' && state.lastOutcome.ok ? (
        <Panel>
          <View style={styles.inline}>
            <Lottie name="done" size={32} />
            <View style={styles.flex}><Body>{state.result}</Body></View>
          </View>
          <FetchedLogs state={state} />
        </Panel>
      ) : null}

      <Panel>
        <Label>{t('installer.actionEyebrow')}</Label>
        <Strong>{release.available ? t('installer.sends', { version: release.version }) : t('installer.noRelease')}</Strong>
        <Button label={t('installer.install')} disabled={!usable} onPress={() => install(release.file)} />
        <Button label={t('installer.update')} kind="secondary" disabled={!usable} onPress={() => update(release.file)} />
      </Panel>

      {state.coding?.known ? (
        <Panel>
          <Label>{t('installer.codingEyebrow')}</Label>
          <CodingPanel coding={state.coding} ready={ready} />
        </Panel>
      ) : null}

      <View style={styles.actions}>
        {!state.restart ? <Button label={t('installer.restartAsk')} kind="plain" disabled={!ready} onPress={askRestart} /> : null}
        <ToolsPanel ready={ready} testApp={built.testApp} example={built.controllerExample} />
      </View>
    </View>
  );
}

export function FinishStep({
  state, onPairNow, onBackToCar, onBackToInstall, onConnectAgain,
}: {
  state: InstallerState;
  onPairNow: () => void;
  onBackToCar: () => void;
  onBackToInstall: () => void;
  onConnectAgain: () => void;
}) {
  const styles = useStyles(makeStyles);
  const ready = state.connected && state.target && !state.busy;

  if (state.busy && state.restarting) {
    return (
      <View style={styles.step}>
        <View style={styles.hero}><Lottie name="restart" size={116} /></View>
        <View style={styles.lead}>
          <Title>{t('installer.restartingTitle')}</Title>
          <Body muted>{t('installer.restartingBody')}</Body>
        </View>
      </View>
    );
  }

  if (state.connected && state.restart) {
    return (
      <View style={styles.step}>
        <View style={styles.hero}><Lottie name="restart" size={108} /></View>
        <Title>{t('installer.restartQuestion')}</Title>
        {state.coding?.known && !state.coding.coded && state.coding.codable ? (
          <Panel style={styles.warnPanel}>
            <Label>{t('installer.codingEyebrow')}</Label>
            <Body muted>{t('installer.codeBeforeRestart')}</Body>
            <CodingPanel coding={state.coding} ready={ready} />
          </Panel>
        ) : null}
        <Panel>
          <Body>{t('installer.restartBody')}</Body>
          <Button label={t('installer.restart')} onPress={() => runTool('restartIdrive')} />
          <Button label={t('common.later')} kind="plain" onPress={dismissRestart} />
        </Panel>
      </View>
    );
  }

  const updateDone = state.lastOutcome?.kind === 'update';
  return (
    <View style={styles.step}>
      <View style={styles.hero}><Lottie name="done" size={108} /></View>
      <View style={styles.lead}>
        <Title>{t(state.restarted ? 'installer.doneRestartedTitle' : 'installer.doneTitle')}</Title>
        <Body muted>{updateDone ? t('installer.updated') : t(state.restarted ? 'installer.doneRestartedBody' : 'installer.doneBody')}</Body>
      </View>
      {state.connected && state.coding?.known && !state.coding.coded ? (
        <Panel style={styles.warnPanel}>
          <Label>{t('installer.codingEyebrow')}</Label>
          <CodingPanel coding={state.coding} ready={ready} />
        </Panel>
      ) : null}
      <Panel>
        <Label>{t('installer.nextStepsEyebrow')}</Label>
        <Checklist items={[t('installer.nextStep1'), t('installer.nextStep2'), t('installer.nextStep3')]} />
      </Panel>
      <View style={styles.actions}>
        <Button label={t('installer.pairNow')} onPress={onPairNow} />
        <Button label={t('installer.backToCar')} kind="secondary" onPress={onBackToCar} />
        {state.connected && state.target
          ? <Button label={t('installer.backToTools')} kind="plain" onPress={onBackToInstall} />
          : <Button label={t('installer.connectAgain')} kind="plain" onPress={onConnectAgain} />}
      </View>
    </View>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  step: { gap: 18 },
  hero: { alignItems: 'center', paddingVertical: 4 },
  lead: { gap: 6 },
  flex: { flex: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  progressBox: { gap: 8 },
  statusStrip: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: -6 },
  statusLeft: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  statusText: { color: colors.ok, fontSize: 14, fontWeight: '600' },
  warnPanel: { borderWidth: 1, borderColor: colors.warn },
  actions: { gap: 8 },
});
