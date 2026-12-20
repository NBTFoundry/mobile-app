// SPDX-License-Identifier: MPL-2.0
/**
 * Guided installer wizard: prepares the NBT Manager release, guides Wi-Fi adapter or ENET
 * cable connection, installs or updates NBT Manager over SSH, handles head-unit coding and
 * restart, and hands off to pairing.
 */
import { useEffect, useMemo, useState } from 'react';
import { BackHandler, ScrollView, StyleSheet } from 'react-native';
import type { AppState } from '../App';
import { newerOnline } from '../installer/release';
import { bundled, chosenRelease, clearInstalledOutcome, connect, defaults, disconnect, resetWizardOutcome, useInstaller } from '../installer/session';
import { downloadableInstaller } from '../../modules/car-install';
import { effectiveStep, previousStep, stepIndex, type ConnectionMethod, type WizardStep } from '../installer/wizard';
import { ConnectionSettingsDialog, WizardHeader, WizardLogsDialog } from '../installer/WizardChrome';
import { FinishStep, InstallStep } from '../installer/WizardConnected';
import { ConnectStep, MethodStep, PrepareStep } from '../installer/WizardSteps';
import { prepareInstallerCore, useInstallerCore } from '../installer/core/loader';
import { t } from '../i18n';
import { Body, Button, Panel } from '../ui/kit';
import { fetchCatalog } from '../store/catalog';
import { useDownloads } from '../store/downloads';
import { useBetas } from '../store/preferences';
import { Enter } from '../ui/motion';

let savedMethod: ConnectionMethod = 'wifi';

export function InstallerScreen({ app }: { app: AppState }) {
  const state = useInstaller();
  const betas = useBetas();
  const core = useInstallerCore();
  useEffect(() => { void prepareInstallerCore(app.catalog?.installerCore, betas); }, [app.catalog?.installerCore, betas]);
  const built = useMemo(() => bundled(), []);
  // NBT Evo's release until the core has read the head unit (an original NBT takes its own).
  const unit = state.platform;
  // The library's file is checked by the installer core once per release held.
  const release = useMemo(() => chosenRelease(app.library, unit), [app.library, unit]);
  const online = newerOnline(app.catalog, betas, built, release, unit);
  const download = useDownloads().manager;
  // Nothing to send yet: the catalog says what to download, read now if the app has not.
  const { setCatalog } = app;
  const lacking = (built.files && !release.available) || (downloadableInstaller && !app.catalog?.installerCore?.length);
  useEffect(() => {
    if (lacking) void fetchCatalog().then(setCatalog, () => undefined);
  }, [lacking, setCatalog]);

  const initial = useMemo(() => defaults(), []);
  const [manualStep, setManualStep] = useState<WizardStep>('prepare');
  const [direction, setDirection] = useState<'right' | 'left' | 'none'>('none');
  const [method, setMethodState] = useState<ConnectionMethod>(savedMethod);
  const [logsOpen, setLogsOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [host, setHost] = useState(initial.host);
  const [port, setPort] = useState(String(initial.port));
  const [user, setUser] = useState(initial.user);
  const [password, setPassword] = useState(initial.password);
  const [gateway, setGateway] = useState('');

  const setMethod = (next: ConnectionMethod) => {
    savedMethod = next;
    setMethodState(next);
  };
  const goStep = (next: WizardStep, dir: 'right' | 'left' | 'none') => {
    setDirection(dir);
    setManualStep(next);
  };
  const step = effectiveStep(manualStep, state);
  const enterFrom = step === manualStep ? direction : stepIndex(step) > stepIndex(manualStep) ? 'right' : 'left';

  useEffect(() => () => resetWizardOutcome(), []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const prev = previousStep(manualStep, state);
      if (!prev) return false;
      if (prev === 'install') clearInstalledOutcome();
      setDirection('left');
      setManualStep(prev);
      return true;
    });
    return () => sub.remove();
  }, [manualStep, state]);

  const startConnect = () => void connect({
    host: host.trim(), port: Number(port) || 0, user: user.trim(), password,
    gateway: gateway.trim() || null,
  });
  const resetSettings = () => {
    setHost(initial.host);
    setPort(String(initial.port));
    setUser(initial.user);
    setPassword(initial.password);
    setGateway('');
  };

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <WizardHeader step={step} state={state} onOpenLogs={() => setLogsOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)} />
      <Enter key={step} from={enterFrom}>
        {core !== 'ready' ? (
          <Panel>
            <Body>{t(core === 'loading' ? 'installer.preparingCore' : 'installer.coreUnavailable')}</Body>
            {core === 'failed' ? <Button label={t('installer.tryAgain')} onPress={() => {
              void fetchCatalog().then(c => { setCatalog(c); void prepareInstallerCore(c.installerCore, betas); },
                () => prepareInstallerCore(app.catalog?.installerCore, betas));
            }} /> : null}
          </Panel>
        ) : step === 'prepare' ? (
          <PrepareStep built={built} release={release} online={online} download={download}
            onNext={() => goStep('method', 'right')} />
        ) : step === 'method' ? (
          <MethodStep method={method} onSelect={setMethod}
            onNext={() => goStep('connect', 'right')} onBack={() => goStep('prepare', 'left')} />
        ) : step === 'connect' ? (
          <ConnectStep method={method} state={state} onConnect={startConnect}
            onBack={() => goStep('method', 'left')} onOpenLogs={() => setLogsOpen(true)} />
        ) : step === 'install' ? (
          <InstallStep state={state} built={built} release={release} online={online} download={download} onOpenLogs={() => setLogsOpen(true)} />
        ) : (
          <FinishStep state={state}
            onPairNow={() => {
              if (state.running) disconnect();
              resetWizardOutcome();
              app.go({ tab: 'car', page: 'pairing' });
            }}
            onBackToCar={() => {
              if (state.running) disconnect();
              resetWizardOutcome();
              app.go({ tab: 'car' });
            }}
            onBackToInstall={() => {
              clearInstalledOutcome();
              goStep('install', 'left');
            }}
            onConnectAgain={() => {
              resetWizardOutcome();
              goStep('connect', 'left');
            }} />
        )}
      </Enter>
      {logsOpen ? <WizardLogsDialog state={state} onClose={() => setLogsOpen(false)} /> : null}
      {settingsOpen ? (
        <ConnectionSettingsDialog host={host} port={port} user={user} password={password} gateway={gateway}
          onHost={setHost} onPort={setPort} onUser={setUser} onPassword={setPassword} onGateway={setGateway}
          onReset={resetSettings} onClose={() => setSettingsOpen(false)} />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 40, gap: 20 },
});
