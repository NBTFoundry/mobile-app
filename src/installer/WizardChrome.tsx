// SPDX-License-Identifier: MPL-2.0
/**
 * Shared chrome for the guided installer wizard: step eyebrow + 5-segment progress track,
 * discreet header buttons for debug logs and connection settings, modal dialogs for both,
 * and a numbered checklist card helper.
 */
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { t, type Key } from '../i18n';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/icons';
import { Body, Button, Label, useColors, useStyles } from '../ui/kit';
import { FetchedLogs, LogPanel } from './LogPanel';
import type { InstallerState } from './state';
import { WIZARD_STEPS, stepIndex, type WizardStep } from './wizard';

const STEP_KEYS: Record<WizardStep, Key> = {
  prepare: 'installer.stepPrepareName',
  method: 'installer.stepMethodName',
  connect: 'installer.stepConnectName',
  install: 'installer.stepInstallName',
  finish: 'installer.stepFinishName',
};

export function WizardHeader({ step, state, onOpenLogs, onOpenSettings }: {
  step: WizardStep;
  state: InstallerState;
  onOpenLogs: () => void;
  onOpenSettings: () => void;
}) {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  const index = stepIndex(step);
  return (
    <View style={styles.header}>
      <View style={styles.topRow}>
        <View style={styles.stepLabel}>
          <Label>{t('installer.wizardStep', { current: index + 1, total: WIZARD_STEPS.length, name: t(STEP_KEYS[step]) })}</Label>
        </View>
        <View style={styles.actions}>
          {!state.running ? (
            <Pressable accessibilityRole="button" accessibilityLabel={t('installer.settings')}
              onPress={onOpenSettings} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
              <Icon name="sliders" size={18} color={colors.muted} />
            </Pressable>
          ) : null}
          <Pressable accessibilityRole="button" accessibilityLabel={t('installer.debugLogTitle')}
            onPress={onOpenLogs} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
            <View>
              <Icon name="logs" size={18} color={colors.muted} />
              {state.log.length ? <View style={styles.logDot} /> : null}
            </View>
          </Pressable>
        </View>
      </View>
      <View style={styles.track} accessibilityElementsHidden importantForAccessibility="no">
        {WIZARD_STEPS.map((name, i) => (
          <View key={name} style={[
            styles.segment,
            i < index ? styles.segmentDone : i === index ? styles.segmentActive : styles.segmentIdle,
          ]} />
        ))}
      </View>
    </View>
  );
}

export function Checklist({ items }: { items: readonly string[] }) {
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.checklist}>
      {items.map((item, i) => (
        <View key={i} style={styles.checkRow}>
          <View style={styles.badge}>
            <Text style={styles.badgeText}>{i + 1}</Text>
          </View>
          <View style={styles.checkBody}><Body>{item}</Body></View>
        </View>
      ))}
    </View>
  );
}

export function WizardLogsDialog({ state, onClose }: { state: InstallerState; onClose: () => void }) {
  return (
    <Dialog title={t('installer.debugLogTitle')} onClose={onClose}>
      {state.log.length ? <LogPanel bare state={state} /> : <Body muted>{t('log.none')}</Body>}
      <FetchedLogs state={state} />
    </Dialog>
  );
}

function Field({ label, value, onChange, numeric, secret, placeholder }: {
  label: string; value: string; onChange: (text: string) => void; numeric?: boolean; secret?: boolean; placeholder?: string;
}) {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  return (
    <View style={styles.field}>
      <Label plain>{label}</Label>
      <TextInput value={value} onChangeText={onChange} autoCapitalize="none" autoCorrect={false}
        secureTextEntry={secret} keyboardType={numeric ? 'number-pad' : 'default'} style={styles.input}
        accessibilityLabel={label} placeholderTextColor={colors.muted} placeholder={placeholder} />
    </View>
  );
}

export function ConnectionSettingsDialog({
  host, port, user, password, gateway,
  onHost, onPort, onUser, onPassword, onGateway, onReset, onClose,
}: {
  host: string; port: string; user: string; password: string; gateway: string;
  onHost: (v: string) => void; onPort: (v: string) => void; onUser: (v: string) => void;
  onPassword: (v: string) => void; onGateway: (v: string) => void; onReset: () => void; onClose: () => void;
}) {
  return (
    <Dialog title={t('installer.settings')} onClose={onClose}>
      <Field label={t('installer.address')} value={host} onChange={onHost} />
      <Field label={t('installer.port')} value={port} onChange={onPort} numeric />
      <Field label={t('installer.user')} value={user} onChange={onUser} />
      <Field label={t('installer.password')} value={password} onChange={onPassword} secret />
      <Field label={t('installer.gateway')} value={gateway} onChange={onGateway} placeholder={t('installer.automatic')} />
      <Button label={t('installer.resetDefaults')} kind="plain" onPress={onReset} />
    </Dialog>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  header: { gap: 8 },
  topRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 40 },
  stepLabel: { flex: 1, paddingRight: 8 },
  actions: { flexDirection: 'row', alignItems: 'center', marginRight: -10 },
  iconButton: { minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
  logDot: { position: 'absolute', top: -2, right: -3, width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent },
  track: { flexDirection: 'row', gap: 6 },
  segment: { flex: 1, height: 3, borderRadius: Math.min(colors.corner, 2) },
  segmentDone: { backgroundColor: colors.accent },
  segmentActive: { backgroundColor: colors.glow },
  segmentIdle: { backgroundColor: colors.line },
  checklist: { gap: 14 },
  checkRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  badge: {
    width: 26, height: 26, marginTop: 1, borderRadius: Math.min(colors.corner, 8),
    backgroundColor: colors.page, borderWidth: 1, borderColor: colors.line,
    alignItems: 'center', justifyContent: 'center',
  },
  badgeText: { color: colors.accent, fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] },
  checkBody: { flex: 1 },
  field: { gap: 6 },
  input: {
    color: colors.text, borderWidth: 1, borderColor: colors.line,
    borderRadius: Math.min(colors.corner, 12), paddingHorizontal: 12, minHeight: 48, fontSize: 16,
  },
});
