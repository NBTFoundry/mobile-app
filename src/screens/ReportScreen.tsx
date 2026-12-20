// SPDX-License-Identifier: MPL-2.0
/** Report a problem: what it is about, the sender's words, what goes with them, an optional
 * contact. Sent to the developers' intake (docs/bug-reports.md); kept here until it went. About
 * another developer's application, a note leads to that developer too. */
import { useState } from 'react';
import { Linking, ScrollView, Share, StyleSheet, TextInput } from 'react-native';
import type { AppState } from '../App';
import { CarLink } from '../../modules/car-link';
import { composeReport, type About } from '../bugreport/compose';
import { phoneFacts } from '../bugreport/facts';
import { phoneLog } from '../bugreport/phoneLog';
import { queueReport, type NewPart } from '../bugreport/queue';
import { CONTACT_MAX, DESCRIPTION_MAX, reportCode } from '../bugreport/rules';
import { sendReport, type SendResult } from '../bugreport/send';
import { makerOf } from '../store/appMaker';
import { installerUnit } from '../installer/session';
import { carPlatform } from '../protocol/platform';
import { fetchCatalog } from '../store/catalog';
import { CommunityNote, MakerLine } from '../ui/AppMaker';
import { Dialog } from '../ui/Dialog';
import { Body, Busy, Button, IconTile, Label, Panel, Progress, Row, Strong, Title, useColors, useStyles } from '../ui/kit';
import { t, type Key } from '../i18n';
import { ReportAttachments, type Attachments } from './ReportAttachments';
import { ReportQueue } from './ReportQueue';

const PRIVACY = 'https://nbtfoundry.github.io/privacy.html#reports';
const TEXT = 'text/plain; charset=utf-8';
const NOTHING: Attachments = { logs: [], activity: true, pictures: [] };
const ABOUT_KEYS: Record<Exclude<About['kind'], 'app'>, Key> = {
  phone: 'report.aboutPhone', manager: 'report.aboutManager', install: 'report.aboutInstall',
};
const RESULT_KEYS: Record<Exclude<SendResult, 'refused'>, Key> = { sent: 'report.sent', later: 'report.later', off: 'report.off' };

type Outcome = { phase: 'sending'; done: number; total: number } | { phase: 'failed'; text: string }
  | { phase: Exclude<SendResult, 'refused'>; id: string };

export function ReportScreen({ state }: { state: AppState }) {
  const colors = useColors();
  const styles = useStyles(makeStyles);
  const { car, catalog } = state;
  const [about, setAbout] = useState<About>({ kind: 'phone' });
  const [choosing, setChoosing] = useState(false);
  const [description, setDescription] = useState('');
  const [contact, setContact] = useState('');
  const [attached, setAttached] = useState<Attachments>(NOTHING);
  const [outcome, setOutcome] = useState<Outcome>();
  const [round, setRound] = useState(0);

  const appName = (id: string) => catalog?.apps.find(app => app.id === id)?.name ?? id;
  /** Who makes what a report is about: another developer's application is theirs to fix. */
  const makerFor = (value: About) => (value.kind === 'app' ? makerOf(catalog?.apps.find(app => app.id === value.app)) : undefined);
  const aboutName = (value: About) => (value.kind === 'app' ? appName(value.app) : t(ABOUT_KEYS[value.kind]));
  const choices: About[] = [{ kind: 'phone' }, { kind: 'manager' }, { kind: 'install' },
    ...(car?.apps ?? []).map(app => ({ kind: 'app' as const, app: app.id }))];
  const choose = (next: About) => {
    setChoosing(false);
    // Logs read for another application are not this one's.
    if (next.kind !== about.kind || (next.kind === 'app' && about.kind === 'app' && next.app !== about.app)) {
      setAttached(old => ({ ...old, logs: [] }));
    }
    setAbout(next);
  };

  const send = async () => {
    const id = CarLink.randomHex(16);
    const activity = attached.activity ? phoneLog() : undefined;
    const logs = activity ? [...attached.logs, activity] : attached.logs;
    const parts: NewPart[] = [
      ...logs.map(log => ({ path: `log/${log.name}`, type: TEXT, text: log.text })),
      ...attached.pictures.map((picture, index) => ({ path: `image/${index + 1}`, type: picture.type, uri: picture.uri })),
    ];
    // An installer session may be for a different car from the one selected in Apps.
    const installedOn = about.kind === 'install' ? installerUnit() : undefined;
    const manager = installedOn ? undefined : car?.manager?.version;
    const text = composeReport({
      id, about, description, contact,
      files: [...logs.map(log => `${log.name}.log`), ...attached.pictures.map((picture, index) => `image-${index + 1}.${picture.ext}`)],
      manager: manager && /^[A-Za-z0-9._-]{1,48}$/.test(manager) ? manager : undefined,
      unit: installedOn ?? (car?.manager ? carPlatform(car) : undefined),
      link: installedOn || !car ? 'none' : car.connection === 'usb' ? 'usb' : 'wifi',
    }, phoneFacts());
    setOutcome({ phase: 'sending', done: 0, total: parts.length + 1 });
    if (!text || !await queueReport(id, [...parts, { path: 'report', type: TEXT, text }], __DEV__)) {
      setOutcome({ phase: 'failed', text: t('report.notSaved') });
      return;
    }
    // The intake's address comes with the catalog: read it now when the app never has.
    const known = catalog ?? await fetchCatalog().then(next => { state.setCatalog(next); return next; }, () => undefined);
    const result = await sendReport(id, known, (done, total) => setOutcome({ phase: 'sending', done, total }));
    setRound(n => n + 1);
    if (result === 'refused') {
      setOutcome({ phase: 'failed', text: t('report.refused') });
      return;
    }
    setDescription('');
    setAttached(NOTHING);
    setOutcome({ phase: result, id });
  };

  const sending = outcome?.phase === 'sending';
  const ended = outcome && outcome.phase !== 'sending' && outcome.phase !== 'failed' ? outcome : undefined;
  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <Title>{t('report.title')}</Title>
      {ended ? <Panel>
        <Strong>{t(RESULT_KEYS[ended.phase])}</Strong>
        <Body>{t('report.code', { code: reportCode(ended.id) })}</Body>
        <Button label={t('report.shareCode')} kind="secondary"
          onPress={() => void Share.share({ message: reportCode(ended.id) }).catch(() => undefined)} />
        <Button label={t('report.another')} kind="plain" onPress={() => setOutcome(undefined)} />
      </Panel> : <>
        <Body muted>{t('report.intro')}</Body>
        <Row compact icon={<IconTile small name="help" />} title={t('report.about')} value={aboutName(about)}
          onPress={sending ? undefined : () => setChoosing(true)} />
        <CommunityNote maker={makerFor(about)} />
        <Label plain>{t('report.description')}</Label>
        <TextInput value={description} onChangeText={setDescription} maxLength={DESCRIPTION_MAX} multiline editable={!sending}
          textAlignVertical="top" placeholder={t('report.descriptionHint')} placeholderTextColor={colors.muted}
          style={[styles.input, styles.description]} accessibilityLabel={t('report.description')} />
        <ReportAttachments car={car} about={about} value={attached} onChange={setAttached} />
        <Label plain>{t('report.contact')}</Label>
        <TextInput value={contact} onChangeText={setContact} maxLength={CONTACT_MAX} editable={!sending} autoCapitalize="none"
          autoCorrect={false} keyboardType="email-address" placeholder={t('report.contactHint')}
          placeholderTextColor={colors.muted} style={styles.input} accessibilityLabel={t('report.contact')} />
        <Body muted>{t('report.privacy')}</Body>
        {outcome?.phase === 'failed' ? <Body>{outcome.text}</Body> : null}
        {sending ? <>
          <Busy text={t('report.sending')} />
          <Progress value={outcome.done / outcome.total} />
        </> : <Button label={t('report.send')} disabled={description.trim().length < 10} onPress={() => void send()} />}
        <Button label={t('report.privacyLink')} kind="plain" onPress={() => void Linking.openURL(PRIVACY)} />
      </>}
      <ReportQueue catalog={catalog} round={round} />
      {choosing ? <Dialog title={t('report.about')} onClose={() => setChoosing(false)}>
        {choices.map(choice => <Row key={choice.kind === 'app' ? `app ${choice.app}` : choice.kind} title={aboutName(choice)}
          badge={<MakerLine maker={makerFor(choice)} />} tag={aboutName(choice) === aboutName(about) ? t('common.selected') : undefined} onPress={() => choose(choice)} />)}
      </Dialog> : null}
    </ScrollView>
  );
}

const makeStyles = (colors: ReturnType<typeof useColors>) => StyleSheet.create({
  page: { padding: 20, paddingBottom: 32, gap: 16 },
  input: { color: colors.text, borderWidth: 1, borderColor: colors.line, borderRadius: Math.min(colors.corner, 12),
    paddingHorizontal: 16, minHeight: 48, fontSize: 16 },
  description: { minHeight: 140, paddingVertical: 12 },
});
