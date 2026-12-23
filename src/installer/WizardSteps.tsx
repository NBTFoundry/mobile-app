// SPDX-License-Identifier: MPL-2.0
/**
 * Steps 1–3 of the guided installer wizard: Prepare (release & disclaimer),
 * Connection method (Wi-Fi ENET adapter vs ENET cable / Ethernet tethering), and
 * Connect (method-tailored checklist, quick Android settings, SSH confirmation).
 */
import { Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { t, type Key } from '../i18n';
import type { CatalogApp, CatalogRelease } from '../store/catalog';
import { isDownloading, startDownload, type DownloadState } from '../store/downloads';
import { Icon, type IconName } from '../ui/icons';
import { Body, Button, Heading, IconTile, Panel, Progress, ProgressButton, Strong, Title, formatSize, useColors, useStyles } from '../ui/kit';
import { Lottie } from '../ui/Lottie';
import type { BuiltIn, InstallRelease } from './release';
import { answerActivation, disconnect } from './session';
import { overall, type InstallerState } from './state';
import { EntryNav2Unlock } from './UnitNotes';
import { Checklist } from './WizardChrome';
import type { ConnectionMethod } from './wizard';

function openWifiSettings(): void {
  void Linking.sendIntent('android.settings.WIFI_SETTINGS')
    .catch(() => Linking.sendIntent('android.settings.SETTINGS'))
    .catch(() => undefined);
}

function openTetheringSettings(): void {
  void Linking.sendIntent('android.settings.TETHER_SETTINGS')
    .catch(() => Linking.sendIntent('android.settings.WIRELESS_SETTINGS'))
    .catch(() => Linking.sendIntent('android.settings.SETTINGS'))
    .catch(() => undefined);
}

export function PrepareStep({
  built, release, online, download, onNext,
}: {
  built: BuiltIn;
  release: InstallRelease;
  online?: { app: CatalogApp; release: CatalogRelease };
  download?: DownloadState;
  onNext: () => void;
}) {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  const downloading = isDownloading(download);
  const downloadSize = online ? online.release.files.reduce((sum, f) => sum + f.size, 0) : 0;
  return (
    <View style={styles.step}>
      <View style={styles.hero}>
        <Lottie key={release.available && !online ? 'done' : 'download'}
          name={release.available && !online ? 'done' : 'download'} size={104} />
      </View>
      <View style={styles.lead}>
        <Title>{t('installer.stepPrepareTitle')}</Title>
        <Body muted>{t('installer.stepPrepareBody')}</Body>
      </View>
      <Panel style={styles.warnPanel}>
        <View style={styles.warnRow}>
          <Icon name="alert" size={18} color={colors.warn} />
          <Text style={styles.warnText}>{t('legal.risk')}</Text>
        </View>
      </Panel>
      <Panel>
        {!built.files && !release.available ? (
          <Body>{t('installer.noFiles')}</Body>
        ) : release.available ? (
          <>
            <View style={styles.inline}>
              <Icon name="check" size={20} color={colors.ok} />
              <View style={styles.flex}><Strong>{t('installer.releaseReady', { version: release.version })}</Strong></View>
            </View>
            {/* The unit is known only once connected: another is offered its own release then. */}
            <Body muted>{t('installer.releaseEvo')}</Body>
            {online ? (
              <>
                <Body muted>{t('app.online', { version: `NBT Manager ${online.release.version}` })}</Body>
                {downloading
                  ? <ProgressButton value={download.fraction} label={t('store.downloading', { percent: Math.floor(download.fraction * 100) })} />
                  : <Button kind="secondary" label={t('store.download', { size: formatSize(downloadSize) })}
                    onPress={() => startDownload(online.app, online.release)} />}
              </>
            ) : null}
          </>
        ) : online ? (
          <>
            <Strong>{t('app.online', { version: `NBT Manager ${online.release.version}` })}</Strong>
            <Body muted>{t('installer.getFirst')}</Body>
            {downloading
              ? <ProgressButton value={download.fraction} label={t('store.downloading', { percent: Math.floor(download.fraction * 100) })} />
              : <Button label={t('store.download', { size: formatSize(downloadSize) })}
                onPress={() => startDownload(online.app, online.release)} />}
          </>
        ) : (
          <Body>{t('installer.noRelease')}</Body>
        )}
        {download && !downloading ? <Body>{download.problem}</Body> : null}
      </Panel>
      <EntryNav2Unlock />
      <View style={styles.actions}>
        {release.available
          ? <Button label={t('installer.continue')} onPress={onNext} />
          : <Button label={t('installer.skipTools')} kind="plain" disabled={downloading} onPress={onNext} />}
      </View>
    </View>
  );
}

const METHODS: { id: ConnectionMethod; icon: IconName; title: Key; body: Key; tag: Key }[] = [
  { id: 'wifi', icon: 'wifi', title: 'installer.methodWifiTitle', body: 'installer.methodWifiBody', tag: 'installer.methodWifiTag' },
  { id: 'cable', icon: 'cable', title: 'installer.methodCableTitle', body: 'installer.methodCableBody', tag: 'installer.methodCableTag' },
];

export function MethodStep({
  method, onSelect, onNext, onBack,
}: {
  method: ConnectionMethod;
  onSelect: (method: ConnectionMethod) => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const styles = useStyles(makeStyles);
  const isIos = Platform.OS === 'ios';
  return (
    <View style={styles.step}>
      <View style={styles.hero}>
        <Lottie key={method} name={method === 'wifi' ? 'connect' : 'cable'} size={108} />
      </View>
      <View style={styles.lead}>
        <Title>{t('installer.stepMethodTitle')}</Title>
        <Body muted>{t('installer.stepMethodBody')}</Body>
      </View>
      <View style={styles.methods} accessibilityRole="radiogroup">
        {METHODS.map(opt => {
          const selected = method === opt.id;
          return (
            <Pressable key={opt.id} accessibilityRole="radio" accessibilityState={{ selected }}
              onPress={() => onSelect(opt.id)}
              style={({ pressed }) => [styles.methodCard, selected && styles.methodSelected, pressed && styles.pressed]}>
              <View style={styles.methodHeader}>
                <IconTile name={opt.icon} />
                <View style={styles.flex}><Strong>{t(opt.title)}</Strong></View>
                <Text style={[styles.tag, selected && styles.tagSelected]}>
                  {t(isIos && opt.id === 'cable' ? 'installer.methodCableTagIos' : opt.tag)}
                </Text>
                <View style={[styles.radio, selected && styles.radioSelected]}>
                  {selected ? <View style={styles.radioDot} /> : null}
                </View>
              </View>
              <Body muted>{t(isIos && opt.id === 'cable' ? 'installer.methodCableBodyIos' : opt.body)}</Body>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.actions}>
        <Button label={t('installer.continue')} onPress={onNext} />
        <Button label={t('installer.previous')} kind="plain" onPress={onBack} />
      </View>
    </View>
  );
}

export function ConnectStep({
  method, state, onConnect, onBack, onOpenLogs,
}: {
  method: ConnectionMethod;
  state: InstallerState;
  onConnect: () => void;
  onBack: () => void;
  onOpenLogs: () => void;
}) {
  const styles = useStyles(makeStyles);
  const isIos = Platform.OS === 'ios';
  const bar = overall(state);

  if (state.ask) {
    return (
      <View style={styles.step}>
        <View style={styles.hero}><Lottie name="unlock" size={112} /></View>
        <Title>{t('installer.sshQuestion')}</Title>
        <Panel style={styles.warnPanel}>
          <Body>{t('installer.sshBody')}</Body>
        </Panel>
        <View style={styles.actions}>
          <Button label={t('installer.turnOn')} onPress={() => answerActivation(true)} />
          <Button label={t('common.cancel')} kind="plain" onPress={() => answerActivation(false)} />
        </View>
      </View>
    );
  }

  if (state.running && !state.connected) {
    return (
      <View style={styles.step}>
        <View style={styles.hero}><Lottie name={method === 'wifi' ? 'connect' : 'cable'} size={116} /></View>
        <View style={styles.lead}>
          <Title>{t('installer.connectingTitle')}</Title>
          <Body muted>{bar?.text ?? t('installer.connectingHint')}</Body>
        </View>
        {bar ? <Progress value={bar.value} /> : null}
        <View style={styles.actions}>
          <Button label={t('common.cancel')} kind="plain" onPress={disconnect} />
        </View>
      </View>
    );
  }

  if (state.connected && !state.target) {
    return (
      <View style={styles.step}>
        <View style={styles.hero}><Lottie name="working" size={104} /></View>
        <Title>{t('installer.checkingTarget')}</Title>
        <View style={styles.actions}>
          <Button label={t('installer.disconnect')} kind="plain" onPress={disconnect} />
        </View>
      </View>
    );
  }

  const checklist = method === 'wifi'
    ? [t('installer.wifiStep1'), t('installer.wifiStep2'), t('installer.wifiStep3'), t('installer.wifiStep4')]
    : [t('installer.cableStep1'), t('installer.cableStep2'),
      t(isIos ? 'installer.cableStep3Ios' : 'installer.cableStep3'), t('installer.cableStep4')];
  const needsTetheringPanel = !isIos && state.cableNeedsTethering && !state.connected;
  const hasFeedback = needsTetheringPanel || !!state.result;

  return (
    <View style={styles.step}>
      {!hasFeedback ? (
        <View style={styles.hero}>
          <Lottie key={method} name={method === 'wifi' ? 'connect' : 'cable'} size={104} />
        </View>
      ) : null}
      <Title>{t(method === 'wifi' ? 'installer.connectWifiTitle' : 'installer.connectCableTitle')}</Title>
      {needsTetheringPanel ? (
        <Panel style={styles.warnPanel}>
          <Heading>{t('installer.tetheringTitle')}</Heading>
          <Body>{t('installer.tetheringBody')}</Body>
          <Button label={t('installer.openTetheringSettings')} onPress={openTetheringSettings} />
        </Panel>
      ) : state.result ? (
        <Panel>
          <View style={styles.inline}>
            <Lottie name="failed" size={32} />
            <View style={styles.flex}><Body>{state.result}</Body></View>
          </View>
          <Button label={t('installer.openDebugLog')} kind="plain" onPress={onOpenLogs} />
        </Panel>
      ) : null}
      <Panel>
        <Checklist items={checklist} />
      </Panel>
      {/* iOS lets an app open only its own page in Settings, not Wi-Fi: no button there. */}
      {!isIos && !(needsTetheringPanel && method === 'cable') ? (
        <Button kind="secondary"
          label={t(method === 'wifi' ? 'installer.openWifiSettings' : 'installer.openTetheringSettings')}
          onPress={method === 'wifi' ? openWifiSettings : openTetheringSettings} />
      ) : null}
      <View style={styles.actions}>
        <Button label={t(state.result ? 'installer.tryAgain' : 'installer.connect')} onPress={onConnect} />
        <Button label={t('installer.changeMethod')} kind="plain" onPress={onBack} />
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
  warnPanel: { borderWidth: 1, borderColor: colors.warn },
  warnRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  warnText: { flex: 1, color: colors.warn, fontSize: 13.5, lineHeight: 20 },
  methods: { gap: 12 },
  methodCard: {
    backgroundColor: colors.panel, borderRadius: colors.card, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line,
    padding: 18, gap: 10,
  },
  methodSelected: { borderWidth: 1.5, borderColor: colors.accent },
  methodHeader: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  tag: {
    color: colors.muted, borderColor: colors.line, borderWidth: 1, borderRadius: Math.min(colors.corner, 10),
    fontSize: 11, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', paddingHorizontal: 7, paddingVertical: 2,
  },
  tagSelected: { color: colors.accent, borderColor: colors.accent },
  radio: {
    width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: colors.line,
    alignItems: 'center', justifyContent: 'center',
  },
  radioSelected: { borderColor: colors.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accent },
  pressed: { opacity: 0.8 },
  actions: { gap: 8 },
});
