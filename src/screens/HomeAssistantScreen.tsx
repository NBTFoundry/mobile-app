// SPDX-License-Identifier: MPL-2.0
/** More › Home Assistant: the address, the token and the switch that send HA Bridge's values to
 * the user's own Home Assistant, a test, what the forward does now (car/homeAssistant.ts), how
 * often, and Send now. On Android a second switch lets it go on in the background. A token typed is never shown again: the page says that one is saved. */
import { useEffect, useState } from 'react';
import { AppState as AppFront, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import type { AppState } from '../App';
import { askHaNotice, haBackgroundAvailable, haNoticeAllowed } from '../car/haBackgroundHost';
import { HA_GONE_MS } from '../car/haBackground';
import { READER_MANAGER } from '../car/haReader';
import { useHaReaderOld } from '../car/haReaderHost';
import { haInterval, haStatusLines } from '../car/haStatus';
import { sendHaNow, testHomeAssistant, useHaForwardStatus } from '../car/homeAssistant';
import { describeHaError } from '../car/messages';
import { HA_BRIDGE_APP } from '../protocol/haBridge';
import { HA_TOKEN_MAX, HA_URL_MAX, HaError } from '../protocol/homeAssistant';
import { homeAssistant, loadHomeAssistant, removeHomeAssistantToken, saveHomeAssistant,
  setHomeAssistantBackground, setHomeAssistantOn, useHomeAssistant } from '../store/homeAssistant';
import { Body, Busy, Button, IconTile, Label, Panel, Row, Section, Title, Toggle, useColors, useStyles } from '../ui/kit';
import type { Palette } from '../ui/theme';
import { t } from '../i18n';

const problem = (error: unknown) => (error instanceof HaError ? describeHaError(error.code, error.status) : t('error.storage'));

export function HomeAssistantScreen({ state }: { state: AppState }) {
  const settings = useHomeAssistant();
  useEffect(() => { void loadHomeAssistant(); }, []);
  const { car } = state;
  const missing = car?.apps && !car.apps.some(a => a.id === HA_BRIDGE_APP);
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Title>{t('ha.title')}</Title>
      <Body muted>{t(haBackgroundAvailable && settings.on && settings.background ? 'ha.introBackground' : 'ha.intro')}</Body>
      {settings.ready ? <Form car={car} /> : null}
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

/** The forward's status, how often it reads and sends, and Send now while it may read the car. */
function StatusLines() {
  const status = useHaForwardStatus();
  const [sending, setSending] = useState(false);
  const send = () => {
    setSending(true);
    const done = () => setSending(false);
    void sendHaNow().then(done, done);
  };
  return <View style={styles.lines}>
    {haStatusLines(status).map(line => <Body key={line} muted>{line}</Body>)}
    <Body muted>{haInterval()}</Body>
    <View style={styles.sendNow}>
      <Button label={t('ha.sendNow')} kind="secondary" disabled={sending || !!status.waiting} onPress={send} />
    </View>
    {sending ? <Busy text={t('ha.sending')} /> : null}
  </View>;
}

/** Started once the setting is read, with the address saved. */
function Form({ car }: { car: AppState['car'] }) {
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
  const background = settings.on && !!settings.background;
  const lockedNeedsNewer = useHaReaderOld(car);
  // It never starts without its notification, whose Stop would be nowhere: said here, and looked
  // at again when the app comes back from Android's settings.
  const [allowed, setAllowed] = useState(haNoticeAllowed);
  useEffect(() => {
    const app = AppFront.addEventListener('change', () => setAllowed(haNoticeAllowed()));
    return () => app.remove();
  }, []);
  const turnBackground = async (on: boolean) => {
    setNote(undefined);
    try {
      if (on) setAllowed(await askHaNotice());
      await setHomeAssistantBackground(on);
    } catch {
      setNote(t('error.storage'));
    }
  };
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
    {haBackgroundAvailable ? <Row compact icon={<IconTile small name="phone" />} title={t('ha.background')}
      detail={background && !allowed ? t('ha.backgroundDenied')
        : t(lockedNeedsNewer ? 'ha.backgroundDetailOld' : 'ha.backgroundDetail', { minutes: HA_GONE_MS / 60_000, version: READER_MANAGER })}
      onPress={settings.on ? () => void turnBackground(!background) : undefined}
      right={<Toggle on={background} label={t('ha.background')} disabled={!settings.on}
        onChange={on => void turnBackground(on)} />} /> : null}
  </>;
}

const styles = StyleSheet.create({
  page: { flexGrow: 1, padding: 20, paddingBottom: 32, gap: 20 },
  lines: { gap: 4, paddingTop: 4 },
  sendNow: { paddingTop: 8 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  button: { flexGrow: 1, minWidth: 120 },
});

const makeInput = (colors: Palette) => StyleSheet.create({
  field: { color: colors.text, borderWidth: 1, borderColor: colors.line, borderRadius: Math.min(colors.corner, 12),
    paddingHorizontal: 12, minHeight: 48, fontSize: 16 },
});
