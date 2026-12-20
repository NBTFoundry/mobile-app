// SPDX-License-Identifier: MPL-2.0
/**
 * Steps 4–5 of the guided installer wizard: Install/Update & Coding once connected to QNX,
 * and Finish (head-unit restart, post-install iDrive pairing guidance, or retry).
 */
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { t, type Key } from '../i18n';
import type { CatalogApp, CatalogRelease } from '../store/catalog';
import { isDownloading, startDownload, type DownloadState } from '../store/downloads';
import { Body, Button, Label, Panel, Progress, ProgressButton, Strong, Title, formatSize, useColors, useStyles } from '../ui/kit';
import { Lottie } from '../ui/Lottie';
import { LinkDot } from '../ui/motion';
import { CodingPanel } from './CodingPanel';
import { ORIGINAL_NEXT_STEPS, OriginalCoding, OriginalNotes } from './OriginalNbt';
import { ORIGINAL_NBT } from '../protocol/platform';
import { DisplayPanel } from './DisplayPanel';
import { codingView } from './coding';
import { ThirdPartyPanel } from './ThirdPartyPanel';
import { FetchedLogs } from './LogPanel';
import type { InstallRelease } from './release';
import { askRestart, bundled, cleanAndInstall, disconnect, dismissRestart, install, installerTakes, runTool, update } from './session';
import { cleanupCandidates, overall, updatedKey, type InstallerState } from './state';
import { ToolsPanel } from './ToolsPanel';
import { Checklist } from './WizardChrome';

export function InstallStep({
  state, built, release, online, download, onOpenLogs,
}: {
  state: InstallerState;
  built: ReturnType<typeof bundled>;
  release: InstallRelease;
  /** The head unit's release to download first, when the phone holds none (an original NBT's). */
  online?: { app: CatalogApp; release: CatalogRelease };
  download?: DownloadState;
  onOpenLogs: () => void;
}) {
  const styles = useStyles(makeStyles);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const bar = overall(state);
  // A head unit the loaded installer does not install on (an original NBT, before its update): nothing.
  const unitTaken = installerTakes(state.platform);
  const ready = state.connected && state.target && !state.busy && unitTaken;
  const usable = ready && release.available;
  const candidates = cleanupCandidates(state.thirdParty);
  const unremovable = state.thirdParty?.known ? state.thirdParty.items.filter(i => !i.removable) : [];
  const hasNbtApps = Boolean(state.thirdParty?.known && state.thirdParty.items.some(i => i.stopAgent));
  const original = state.platform === ORIGINAL_NBT;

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

      {state.connected && state.target && !unitTaken ? (
        <Panel style={styles.warnPanel}><Body>{t('installer.unitUnsupported')}</Body></Panel>
      ) : null}
      <Panel>
        <Label>{t('installer.actionEyebrow')}</Label>
        <Strong>{release.available ? t('installer.sends', { version: release.version }) : t('installer.noRelease')}</Strong>
        {!release.available && online ? <>
          <Body muted>{t('app.online', { version: `NBT Manager ${online.release.version}` })}</Body>
          {isDownloading(download)
            ? <ProgressButton value={download.fraction} label={t('store.downloading', { percent: Math.floor(download.fraction * 100) })} />
            : <Button kind="secondary" label={t('store.download', { size: formatSize(online.release.files.reduce((sum, f) => sum + f.size, 0)) })}
              onPress={() => startDownload(online.app, online.release)} />}
          {download && !isDownloading(download) ? <Body>{download.problem}</Body> : null}
        </> : null}
        <Button
          label={t('installer.install')}
          disabled={!usable}
          onPress={() => (candidates.length > 0 ? setConfirmCleanup(true) : install(release.file))}
        />
        <Button label={t('installer.update')} kind="secondary" disabled={!usable} onPress={() => update(release.file)} />
      </Panel>

      {confirmCleanup && candidates.length > 0 ? (
        <Panel style={styles.warnPanel}>
          <Label plain>{t('installer.preinstallCleanTitle')}</Label>
          <Body>{t(hasNbtApps ? 'installer.preinstallCleanBodyNbtApps' : 'installer.preinstallCleanBodyConflicts')}</Body>
          {candidates.map(item => (
            <View key={item.id} style={styles.cleanItem}>
              <Strong>{item.name}</Strong>
              {item.paths.length > 0 ? <Body muted>{item.paths.join('\n')}</Body> : null}
            </View>
          ))}
          {hasNbtApps ? <Body muted>{t('installer.preinstallCleanAgentNote')}</Body> : null}
          {unremovable.length > 0 ? (
            <Body muted>{t('installer.preinstallCleanSkipped', { names: unremovable.map(i => i.name).join(', ') })}</Body>
          ) : null}
          <Button
            label={t('installer.preinstallCleanConfirm')}
            kind="danger"
            disabled={!usable}
            onPress={() => {
              setConfirmCleanup(false);
              cleanAndInstall(candidates.map(i => i.id), release.file);
            }}
          />
          <Button
            label={t('installer.preinstallInstallAnyway')}
            kind="secondary"
            disabled={!usable}
            onPress={() => {
              setConfirmCleanup(false);
              install(release.file);
            }}
          />
          <Button label={t('common.cancel')} kind="plain" onPress={() => setConfirmCleanup(false)} />
        </Panel>
      ) : null}

      <DisplayPanel display={state.display} ready={ready} />
      {original ? <OriginalNotes /> : null}
      {original && state.codingHint ? <OriginalCoding /> : null}
      {state.coding?.known ? (
        <Panel>
          <Label>{t('installer.codingEyebrow')}</Label>
          <CodingPanel coding={state.coding} ready={ready} />
        </Panel>
      ) : null}
      {state.thirdParty?.known && state.thirdParty.items.length > 0 ? (
        <Panel style={state.thirdParty.items.some(i => i.idConflict || i.runtimeConflict) ? styles.warnPanel : undefined}>
          <Label>{t('installer.thirdPartyEyebrow')}</Label>
          <ThirdPartyPanel thirdParty={state.thirdParty} ready={ready} />
        </Panel>
      ) : null}

      <View style={styles.actions}>
        {!state.restart ? <Button label={t('installer.restartAsk')} kind="plain" disabled={!ready} onPress={askRestart} /> : null}
        <ToolsPanel ready={ready} testApp={built.testApp} example={built.controllerExample} platform={state.platform} screen={state.carScreen} />
      </View>
    </View>
  );
}

const NEXT_STEPS: Key[] = ['installer.nextStep1', 'installer.nextStep2', 'installer.nextStep3'];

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
  const original = state.platform === ORIGINAL_NBT;

  if (state.busy && state.restarting) {
    return (
      <View style={styles.step}>
        <View style={styles.hero}><Lottie name="restart" size={116} /></View>
        <View style={styles.lead}>
          <Title>{t('installer.restartingTitle')}</Title>
          <Body muted>{t(original ? 'installer.restartingBodyOriginal' : 'installer.restartingBody')}</Body>
        </View>
      </View>
    );
  }

  if (state.connected && state.restart) {
    return (
      <View style={styles.step}>
        <View style={styles.hero}><Lottie name="restart" size={108} /></View>
        <Title>{t('installer.restartQuestion')}</Title>
        {state.coding?.known && !state.coding.coded ? (
          <Panel style={styles.warnPanel}>
            <Label>{t('installer.codingEyebrow')}</Label>
            {codingView(state.coding).code ? <Body muted>{t('installer.codeBeforeRestart')}</Body> : null}
            <CodingPanel coding={state.coding} ready={ready} />
          </Panel>
        ) : null}
        {original && state.codingHint ? <OriginalCoding warn /> : null}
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
        <Body muted>{updateDone ? t(updatedKey(state.platform))
          : t(state.restarted ? (original ? 'installer.doneRestartedBodyOriginal' : 'installer.doneRestartedBody') : 'installer.doneBody')}</Body>
      </View>
      {state.connected && state.coding?.known && !state.coding.coded ? (
        <Panel style={styles.warnPanel}>
          <Label>{t('installer.codingEyebrow')}</Label>
          <CodingPanel coding={state.coding} ready={ready} />
        </Panel>
      ) : null}
      {state.connected && original && state.codingHint ? <OriginalCoding warn /> : null}
      <Panel>
        <Label>{t('installer.nextStepsEyebrow')}</Label>
        <Checklist items={(original ? ORIGINAL_NEXT_STEPS : NEXT_STEPS).map(key => t(key))} />
        {original ? <Body muted>{t('installer.pairOriginal')}</Body> : null}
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
  cleanItem: { gap: 2 },
  actions: { gap: 8 },
});
