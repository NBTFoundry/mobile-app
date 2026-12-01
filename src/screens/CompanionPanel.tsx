// SPDX-License-Identifier: MPL-2.0
/** An application's page on the phone: its widgets, read every 2 s while shown, and the
 * driver's taps sent back. The application decides what each tap changes: the page is read
 * again shortly after each tap. A list shows the rows the application gave and pages through
 * the rest by asking for another window. A search opens the browser, nothing goes to the car. */
import { useEffect, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { COMPANION_POLL_MS, openCompanion, refreshCompanion, tapCompanion, type CompanionResult } from '../car/companion';
import { searchUrl, windowValue, type Widget } from '../protocol/companion';
import type { CarRecord } from '../store/cars';
import { Dialog } from '../ui/Dialog';
import { Body, Busy, Button, Heading, Label, Panel, Progress, Row } from '../ui/kit';
import { t } from '../i18n';

type Choice = Extract<Widget, { kind: 'choice' }>;
type List = Extract<Widget, { kind: 'list' }>;

/** How long the application gets to answer a tap before the page is read again. */
const TAP_READ_MS = 300;

export function CompanionPanel({ car, app, onClose }: { car: CarRecord; app: string; onClose: () => void }) {
  const [result, setResult] = useState<CompanionResult>();
  const [choosing, setChoosing] = useState<Choice>();
  const [problem, setProblem] = useState<string>();
  /** Opened when the panel opens, and again on Retry. */
  const [round, setRound] = useState(0);
  const mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; }, []);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Read again while the car answers, also while the application is not running.
    const next = (shown: CompanionResult) => {
      if (!live) return;
      setResult(shown);
      if ('page' in shown) {
        timer = setTimeout(() => void refreshCompanion(car, app).then(next), COMPANION_POLL_MS);
      }
    };
    void openCompanion(car, app).then(next);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [car, app, round]);
  /** Sends a tap, then reads the page without waiting 2 s. */
  const tap = async (id: string, value: string) => {
    setProblem(undefined);
    const failed = await tapCompanion(car, app, id, value);
    if (failed) { setProblem(failed); return; }
    await new Promise(resolve => setTimeout(resolve, TAP_READ_MS));
    const shown = await refreshCompanion(car, app);
    if (mounted.current && 'page' in shown) setResult(shown);
  };
  /** Asks list `id` for its rows from `first`. */
  const showRows = (id: string, first: number) => tap(id, windowValue(first));
  const list = (w: List, key: string) => {
    const size = Math.max(w.next - w.first, 1);
    return (
      <View key={key} style={styles.list}>
        <Body muted>{w.label}</Body>
        {w.rows.map(row => <Row key={row.key} title={row.text} onPress={() => void tap(w.id, row.key)} />)}
        {w.total > w.next - w.first ? (
          <View style={styles.pager}>
            <Body muted>{t('companion.rows', { from: w.total ? w.first + 1 : 0, to: w.next, total: w.total })}</Body>
            <View style={styles.buttons}>
              <Button label={t('companion.previous')} kind="plain" disabled={w.first === 0}
                onPress={() => void showRows(w.id, Math.max(w.first - size, 0))} />
              <Button label={t('companion.next')} kind="plain" disabled={w.next >= w.total}
                onPress={() => void showRows(w.id, w.next)} />
            </View>
          </View>
        ) : null}
      </View>
    );
  };
  const retry = () => {
    setResult(undefined); setProblem(undefined);
    setRound(r => r + 1);
  };
  const page = result && 'page' in result ? result.page : undefined;
  const widget = (w: Widget, key: string) => {
    switch (w.kind) {
      case 'title': return <Heading key={key}>{w.text}</Heading>;
      case 'text': return <Body key={key}>{w.text}</Body>;
      case 'button': return <Button key={key} label={w.label} onPress={() => void tap(w.id, '')} />;
      case 'toggle': return <Row key={key} title={w.label} detail={t(w.on ? 'companion.on' : 'companion.off')}
        onPress={() => void tap(w.id, w.on ? '0' : '1')} />;
      case 'choice': return <Row key={key} title={w.label} detail={w.value} onPress={() => setChoosing(w)} />;
      case 'progress': return <View key={key} style={styles.progress}><Body muted>{w.label}</Body>
        <Progress value={w.percent / 100} /></View>;
      case 'list': return list(w, key);
      case 'search': return <Button key={key} label={w.label} kind="plain"
        onPress={() => void Linking.openURL(searchUrl(w.query)).catch(() => undefined)} />;
    }
  };
  return (
    <Panel>
      <Label>{t('companion.title')}</Label>
      {!result ? <Busy text={t('companion.opening')} /> : null}
      {result && 'unsupported' in result ? <Body muted>{t('companion.unsupported')}</Body> : null}
      {result && 'problem' in result ? <Body>{result.problem}</Body> : null}
      {page && !page.on ? <Body muted>{t('companion.notRunning')}</Body> : null}
      {page?.on ? <View style={styles.widgets}>{page.widgets.map((w, i) => widget(w, `${i}:${w.kind}`))}</View> : null}
      {problem ? <Body>{problem}</Body> : null}
      <View style={styles.buttons}>
        {result && 'problem' in result ? <Button label={t('companion.retry')} kind="plain" onPress={retry} /> : null}
        <Button label={t('common.close')} kind="plain" onPress={onClose} />
      </View>
      {choosing ? <Dialog title={choosing.label} onClose={() => setChoosing(undefined)}>
        {choosing.choices.map(value => <Row key={value} title={value}
          tag={value === choosing.value ? t('common.selected') : undefined}
          onPress={() => { setChoosing(undefined); void tap(choosing.id, value); }} />)}
      </Dialog> : null}
    </Panel>
  );
}

const styles = StyleSheet.create({
  widgets: { gap: 12 },
  progress: { gap: 6 },
  list: { gap: 8 },
  pager: { gap: 6 },
  buttons: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
});
