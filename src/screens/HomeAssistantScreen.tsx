// SPDX-License-Identifier: MPL-2.0
/** More › Home Assistant: the address, the token and the switch that send HA Bridge's values to
 * the user's own Home Assistant, a test, and what the forward does now (car/homeAssistant.ts).
 * A token typed is never shown again: the page says that one is saved. */
import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, TextInput, View } from 'react-native';
import type { AppState } from '../App';
import type { HaForwardStatus } from '../car/haForward';
import { testHomeAssistant, useHaForwardStatus } from '../car/homeAssistant';
import { describeHaError } from '../car/messages';
import { HA_BRIDGE_APP } from '../protocol/haBridge';
import { HA_TOKEN_MAX, HA_URL_MAX, HaError } from '../protocol/homeAssistant';
import { homeAssistant, loadHomeAssistant, removeHomeAssistantToken, saveHomeAssistant, setHomeAssistantOn,
  useHomeAssistant } from '../store/homeAssistant';
import { Body, Busy, Button, IconTile, Label, Panel, Row, Section, Title, Toggle, useColors, useStyles } from '../ui/kit';
import type { Palette } from '../ui/theme';
import { formatWhen, t, tn, type Key } from '../i18n';

const WAITING: Record<NonNullable<HaForwardStatus['waiting']>, Key> = {
  off: 'ha.statusOff', link: 'ha.statusLink', app: 'ha.statusApp',
};
const CAR: Record<NonNullable<HaForwardStatus['car']>, Key> = {
  off: 'ha.statusCarOff', unsupported: 'ha.statusCarNone', problem: 'ha.statusCarProblem',
};

/** What the forward does now, what went last and what failed last. */
function statusLines(status: HaForwardStatus): string[] {
  const lines = [t(status.waiting ? WAITING[status.waiting] : status.car ? CAR[status.car] : 'ha.statusReading')];
  if (status.lastSentAt) lines.push(tn('ha.sent', status.sent, { time: formatWhen(status.lastSentAt) }));
  if (status.error) lines.push(t('ha.paused', { reason: describeHaError(status.error, status.errorStatus) }));
  return lines;
}

const problem = (error: unknown) => (error instanceof HaError ? describeHaError(error.code, error.status) : t('error.storage'));

export function HomeAssistantScreen({ state }: { state: AppState }) {
  const settings = useHomeAssistant();
  useEffect(() => { void loadHomeAssistant(); }, []);
  const { car } = state;
  const missing = car?.apps && !car.apps.some(a => a.id === HA_BRIDGE_APP);
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Title>{t('ha.title')}</Title>
      <Body muted>{t('ha.intro')}</Body>
      {settings.ready ? <Form /> : null}
      {car && missing ? <Panel>
        <Body>{t('ha.noApp', { car: car.name })}</Body>
        <Button label={t('ha.getApp')} kind="secondary" onPress={() => state.go({ tab: 'discover', app: HA_BRIDGE_APP })} />
      </Panel> : null}
      <Section title={t('ha.status')}>
        <StatusLines />
      </Section>
    </ScrollView>
  );
}

function StatusLines() {
  const status = useHaForwardStatus();
  return <View style={styles.lines}>{statusLines(status).map(line => <Body key={line} muted>{line}</Body>)}</View>;
}

/** Started once the setting is read, with the address saved. */
function Form() {
  const colors = useColors();
  const input = useStyles(makeInput);
  const settings = useHomeAssistant();
  const [url, setUrl] = useState(() => homeAssistant().url ?? '');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<'save' | 'test'>();
  const [note, setNote] = useState<string>();
  const ready = !!settings.url && settings.token;
  const run = async (what: 'save' | 'test', work: () => Promise<string>) => {
    setBusy(what);
    setNote(undefined);
    try {
      setNote(await work());
    } catch (error) {
      setNote(problem(error));
    } finally {
      setBusy(undefined);
    }
  };
  const save = () => run('save', async () => {
    await saveHomeAssistant(url, token || undefined);
    setUrl(homeAssistant().url ?? url);
    setToken('');
    return t('ha.saved');
  });
  const test = () => run('test', async () => {
    await testHomeAssistant(url, token || undefined);
    return t('ha.testOk');
  });
  const turn = (on: boolean) => void setHomeAssistantOn(on).catch(() => setNote(t('error.storage')));
  const remove = () => void removeHomeAssistantToken().then(() => setNote(undefined), () => setNote(t('error.storage')));
  return <>
    <Panel>
      <Label plain>{t('ha.address')}</Label>
      <TextInput value={url} onChangeText={setUrl} maxLength={HA_URL_MAX} autoCapitalize="none" autoCorrect={false}
        keyboardType="url" textContentType="URL" placeholder="https://" placeholderTextColor={colors.muted}
        accessibilityLabel={t('ha.address')} editable={!busy} style={input.field} />
      <Body muted>{t('ha.addressHelp')}</Body>
      <Label plain>{t('ha.token')}</Label>
      <TextInput value={token} onChangeText={setToken} maxLength={HA_TOKEN_MAX} secureTextEntry autoCapitalize="none"
        autoCorrect={false} autoComplete="off" importantForAutofill="no" placeholder={t('ha.tokenPaste')}
        placeholderTextColor={colors.muted} accessibilityLabel={t('ha.token')} editable={!busy} style={input.field} />
      <Body muted>{t(settings.token ? 'ha.tokenSaved' : 'ha.tokenHelp')}</Body>
      <View style={styles.buttons}>
        <View style={styles.button}><Button label={t('ha.save')} disabled={!!busy || !url.trim()} onPress={() => void save()} /></View>
        <View style={styles.button}><Button label={t('ha.test')} kind="secondary" disabled={!!busy || !url.trim()}
          onPress={() => void test()} /></View>
      </View>
      {busy === 'test' ? <Busy text={t('ha.testing')} /> : null}
      {note ? <Body>{note}</Body> : null}
      {settings.token ? <Button label={t('ha.removeToken')} kind="danger" disabled={!!busy} onPress={remove} /> : null}
    </Panel>
    <Row compact icon={<IconTile small name="home" />} title={t('ha.send')}
      detail={t(ready ? 'ha.sendDetail' : 'ha.needSetup')} onPress={ready ? () => turn(!settings.on) : undefined}
      right={<Toggle on={settings.on} label={t('ha.send')} disabled={!ready} onChange={turn} />} />
  </>;
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 },
  lines: { gap: 4, paddingTop: 4 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  button: { flexGrow: 1, minWidth: 120 },
});

const makeInput = (colors: Palette) => StyleSheet.create({
  field: { color: colors.text, borderWidth: 1, borderColor: colors.line, borderRadius: Math.min(colors.corner, 12),
    paddingHorizontal: 12, minHeight: 48, fontSize: 16 },
});
