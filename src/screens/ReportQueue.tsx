// SPDX-License-Identifier: MPL-2.0
/** Bug reports kept on this phone: those waiting to be sent, and the codes of the last ones sent. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { endReport, loadQueue, type ReportQueue as Queue } from '../bugreport/queue';
import { reportCode } from '../bugreport/rules';
import { sendReport } from '../bugreport/send';
import type { Catalog } from '../store/catalog';
import { Body, Button, Pill, Row, Section } from '../ui/kit';
import { formatDate, t } from '../i18n';

/** `round`: changes when the screen queued or sent a report, so the lists are read again. */
export function ReportQueue({ catalog, round }: { catalog?: Catalog; round: number }) {
  const [queue, setQueue] = useState<Queue>();
  const [busy, setBusy] = useState<string>();
  const [note, setNote] = useState<string>();
  const reload = () => loadQueue().then(setQueue, () => undefined);
  useEffect(() => {
    let live = true;
    void loadQueue().then(next => { if (live) setQueue(next); }, () => undefined);
    return () => { live = false; };
  }, [round]);
  if (!queue || (!queue.reports.length && !queue.history.length)) return null;
  const send = async (id: string) => {
    setBusy(id);
    setNote(undefined);
    const result = await sendReport(id, catalog);
    setNote(result === 'sent' ? t('report.sent') : t(result === 'off' ? 'report.off' : result === 'later' ? 'report.later' : 'report.refused'));
    setBusy(undefined);
    await reload();
  };
  const remove = async (id: string) => {
    await endReport(id, false);
    await reload();
  };
  return <View style={{ gap: 20 }}>
    {queue.reports.length ? <Section title={t('report.waiting')}>
      {queue.reports.map(report => <Row key={report.id} compact title={reportCode(report.id)} detail={formatDate(report.createdAt)}
        right={<Pill label={t('report.sendNow')} filled disabled={busy !== undefined} onPress={() => void send(report.id)} />}>
        <View style={{ alignItems: 'flex-start', marginLeft: -12 }}>
          <Button label={t('report.delete')} kind="plain" disabled={busy !== undefined} onPress={() => void remove(report.id)} />
        </View>
      </Row>)}
      {note ? <Body>{note}</Body> : null}
    </Section> : null}
    {queue.history.length ? <Section title={t('report.sentReports')}>
      {[...queue.history].reverse().map(sent => <Row key={sent.id} compact title={reportCode(sent.id)}
        detail={t('report.sentOn', { date: formatDate(sent.sentAt) })} />)}
    </Section> : null}
  </View>;
}
