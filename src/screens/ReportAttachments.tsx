// SPDX-License-Identifier: MPL-2.0
/** What goes with a bug report: logs read from the car (masked, each can be read first), what
 * this app did since it was opened, and up to three pictures. */
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { useState } from 'react';
import { collectCarLogs } from '../bugreport/collect';
import type { About } from '../bugreport/compose';
import type { ReportLog } from '../bugreport/phoneLog';
import { BUG_RULES, imageKind, type LogName } from '../bugreport/rules';
import { utf8ByteLength } from '../crash/report';
import type { CarRecord } from '../store/cars';
import { Dialog } from '../ui/Dialog';
import { LogText } from '../ui/LogText';
import { Body, Button, IconTile, Pill, Row, Section, Toggle, formatSize } from '../ui/kit';
import { t, type Key } from '../i18n';

export type Picture = { uri: string; name: string; size: number; ext: string; type: string };
export type Attachments = { logs: ReportLog[]; activity: boolean; pictures: Picture[] };

const LOG_TITLES: Record<LogName, Key> = {
  manager: 'log.managerTitle', system: 'car.idriveLog', app: 'report.logApp', crash: 'report.logCrash', phone: 'report.phoneLog',
};

/** The pictures among what was picked, with a note for each file left out. */
async function readPictures(assets: DocumentPicker.DocumentPickerAsset[], room: number): Promise<{ pictures: Picture[]; notes: string[] }> {
  const pictures: Picture[] = [];
  const notes: string[] = [];
  for (const asset of assets.slice(0, room)) {
    const name = asset.name.replace(/[^\x20-\x7e]/g, '?').slice(0, 40);
    try {
      const file = new File(asset.uri);
      const size = asset.size ?? file.size;
      const kind = size > 0 && size <= BUG_RULES.maxImageBytes ? imageKind((await file.bytes()).subarray(0, 16)) : undefined;
      if (kind) pictures.push({ uri: asset.uri, name, size, ...kind });
      else notes.push(t('report.pictureBad', { name }));
    } catch {
      notes.push(t('report.pictureBad', { name }));
    }
  }
  return { pictures, notes };
}

export function ReportAttachments({ car, about, value, onChange }: {
  car?: CarRecord; about: About; value: Attachments; onChange: (next: Attachments) => void;
}) {
  const [reading, setReading] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [viewing, setViewing] = useState<LogName>();
  const shown = value.logs.find(log => log.name === viewing);
  const collect = async (from: CarRecord) => {
    setReading(true);
    setNotes([]);
    try {
      const logs = await collectCarLogs(from, about.kind === 'app' ? about.app : undefined);
      if (logs?.length) onChange({ ...value, logs });
      else setNotes([t(logs ? 'report.noLogs' : 'log.failed')]);
    } finally { setReading(false); }
  };
  const pick = async () => {
    const picked = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: true, type: 'image/*' })
      .catch(() => undefined);
    if (!picked || picked.canceled) return;
    const read = await readPictures(picked.assets, BUG_RULES.maxImages - value.pictures.length);
    setNotes(read.notes);
    if (read.pictures.length) onChange({ ...value, pictures: [...value.pictures, ...read.pictures] });
  };
  return (
    <Section title={t('report.attachments')}>
      {car ? <Row compact icon={<IconTile small name="logs" />} title={t('report.carLogs')} detail={t('report.carLogsDetail')}
        right={<Pill label={t('report.add')} disabled={reading} onPress={() => void collect(car)} />} /> : null}
      {value.logs.map(log => <Row key={log.name} compact title={t(LOG_TITLES[log.name])}
        value={formatSize(utf8ByteLength(log.text))} onPress={() => setViewing(log.name)} />)}
      <Row compact icon={<IconTile small name="activity" />} title={t('report.phoneLog')} detail={t('report.phoneLogDetail')}
        onPress={() => onChange({ ...value, activity: !value.activity })}
        right={<Toggle on={value.activity} label={t('report.phoneLog')} onChange={activity => onChange({ ...value, activity })} />} />
      <Row compact icon={<IconTile small name="phone" />} title={t('report.pictures')} detail={t('report.picturesDetail')}
        right={<Pill label={t('report.add')} disabled={value.pictures.length >= BUG_RULES.maxImages} onPress={() => void pick()} />} />
      {value.pictures.map(picture => <Row key={picture.uri} compact title={picture.name} detail={formatSize(picture.size)}
        right={<Pill label={t('report.remove')}
          onPress={() => onChange({ ...value, pictures: value.pictures.filter(other => other !== picture) })} />} />)}
      {notes.map(note => <Body key={note}>{note}</Body>)}
      {shown ? <Dialog title={t(LOG_TITLES[shown.name])} onClose={() => setViewing(undefined)}>
        <LogText text={shown.text.replace(/\n$/, '')} />
        <Button label={t('report.remove')} kind="plain" onPress={() => {
          setViewing(undefined);
          onChange({ ...value, logs: value.logs.filter(log => log !== shown) });
        }} />
      </Dialog> : null}
    </Section>
  );
}
