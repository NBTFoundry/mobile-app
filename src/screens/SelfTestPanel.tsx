// SPDX-License-Identifier: MPL-2.0
/** The car's last self test (NBT Manager's Settings › Self test): what failed, what was skipped,
 * what passed, and the report shared as a text file. Read when the panel opens. While it is
 * open the panel asks the car every few seconds whether a test runs: it then answers the test
 * applications' phone pages by itself and reads the report again once the test has ended.
 * "Start the self test" asks the car's open App Manager for one. A manager before 0.12.0 has
 * neither: there "Take part in the test" answers the pages of a test the driver then starts. */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { answerSelfTestPages, fetchSelfTest, readSelfTestState, resultLabel, rowTitle, selfTestFile,
  startSelfTest, SELF_TEST_STATE_MS, SELF_TEST_WATCH_MAX_MS, SELF_TEST_WATCH_MS, type SelfTestRead,
  type SelfTestWatch } from '../car/selfTest';
import { laterWhenShown } from '../car/whenShown';
import { SELF_TEST_APPS, sortedRows } from '../protocol/selfTest';
import type { CarHealth, CarRecord } from '../store/cars';
import { Body, Busy, Button, Label, Panel, Row, useColors } from '../ui/kit';
import { formatDateTime, t } from '../i18n';
import { share } from './LogView';

/** After a start the car took: how long it may take to show the test running. */
const STARTED_WITHIN_MS = 8000;

/** `onRead`: a run was read, with its counts. */
export function SelfTestPanel({ car, onClose, onRead }: {
  car: CarRecord; onClose: () => void; onRead?: (run: NonNullable<CarHealth['selfTest']>) => void;
}) {
  const colors = useColors();
  const [read, setRead] = useState<SelfTestRead>();
  const [round, setRound] = useState(0);
  const tell = useEffectEvent((run: NonNullable<CarHealth['selfTest']>) => onRead?.(run));
  useEffect(() => {
    let live = true;
    void fetchSelfTest(car).then(result => {
      if (!live) return;
      setRead(result);
      const report = 'report' in result && !('none' in result.report) ? result.report : undefined;
      if (report) {
        const of = (kind: string) => report.rows.filter(row => row.result === kind).length;
        tell({ time: report.time, passed: of('pass'), failed: of('fail'), skipped: of('skip') });
      }
    });
    return () => {
      live = false;
    };
  }, [car, round]);
  // Taking part: 0 when not, else the number of this watch; what it answered so far.
  const [watch, setWatch] = useState(0);
  const [answered, setAnswered] = useState<string[]>();
  useEffect(() => {
    if (!watch) return;
    let live = true;
    const until = Date.now() + SELF_TEST_WATCH_MAX_MS;
    const done = new Set<string>();
    const round = (): Promise<void> => answerSelfTestPages(car, done).then(now => {
      if (!live) return;
      now.forEach(app => done.add(app));
      if (now.length) setAnswered([...done]);
      if (done.size === SELF_TEST_APPS.length || Date.now() >= until) {
        setWatch(0);
        return;
      }
      return new Promise<void>(resolve => { laterWhenShown(resolve, SELF_TEST_WATCH_MS); }).then(() => (live ? round() : undefined));
    });
    void round();
    return () => {
      live = false;
    };
  }, [car, watch]);
  // The car's own word on whether a test runs: each new one is taken part in once, and its
  // report read when it has ended. `asked`: when a start was taken, until the test shows.
  const [onCar, setOnCar] = useState<SelfTestWatch>();
  const [note, setNote] = useState<string>();
  const [starting, setStarting] = useState(false);
  const seen = useRef<{ run?: string; running: boolean; asked: number }>({ running: false, asked: 0 });
  useEffect(() => {
    let live = true;
    let cancel = () => {};
    const ask = (): Promise<void> => readSelfTestState(car).then(result => {
      if (!live) return;
      setOnCar(result);
      if ('unsupported' in result) return; // an older manager: nothing to ask again
      const state = 'state' in result ? result.state : undefined;
      const last = seen.current;
      if (state?.running && state.run !== last.run) {
        last.run = state.run;
        setAnswered([]);
        setWatch(n => n + 1);
      }
      if (last.running && state && !state.running) setRound(r => r + 1);
      if (last.asked && state?.running) {
        last.asked = 0;
      } else if (last.asked && Date.now() - last.asked > STARTED_WITHIN_MS) {
        last.asked = 0;
        setNote(t('selfTest.notStarted'));
      }
      last.running = !!state?.running;
      cancel = laterWhenShown(() => void ask(), SELF_TEST_STATE_MS);
    });
    void ask();
    return () => {
      live = false;
      cancel();
    };
  }, [car]);
  const start = () => {
    setStarting(true);
    setNote(undefined);
    void startSelfTest(car).then(problem => {
      setStarting(false);
      setNote(problem);
      if (!problem) seen.current.asked = Date.now();
    });
  };
  const report = read && 'report' in read && !('none' in read.report) ? read.report : undefined;
  const count = (result: string) => report?.rows.filter(row => row.result === result).length ?? 0;
  const byHand = !!onCar && 'unsupported' in onCar; // "Take part in the test", as before 0.12.0
  const running = !!onCar && 'state' in onCar && onCar.state.running;
  return (
    <Panel>
      <Label>{t('selfTest.title')}</Label>
      {!read ? <Busy text={t('selfTest.reading')} /> : null}
      {read && 'unsupported' in read ? <Body muted>{t('selfTest.unsupported')}</Body> : null}
      {read && 'problem' in read ? <Body>{read.problem}</Body> : null}
      {read && 'report' in read && 'none' in read.report ? <Body muted>{t('selfTest.none')}</Body> : null}
      {report ? <>
        <Body>{t('selfTest.summary', { passed: count('pass'), failed: count('fail'), skipped: count('skip') })}</Body>
        <Body muted>{t('selfTest.when', { time: formatDateTime(report.time), version: report.version })}</Body>
        <View>{sortedRows(report.rows).map((row, i) => (
          <Row key={`${row.group}.${row.check}.${i}`} title={rowTitle(row)} detail={row.detail || undefined}
            tag={resultLabel(row)}
            tagColor={row.result === 'fail' ? colors.bad : row.result === 'skip' ? colors.warn : colors.ok} />
        ))}</View>
      </> : null}
      {running ? <Busy text={t('selfTest.running', { count: answered?.length ?? 0 })} /> : null}
      {!running && watch ? <Busy text={t('selfTest.takingPart', { count: answered?.length ?? 0 })} /> : null}
      {!running && !watch && answered ? <Body muted>{t('selfTest.tookPart', { count: answered.length })}</Body> : null}
      {note ? <Body>{note}</Body> : null}
      <View style={styles.buttons}>
        {read && !('unsupported' in read) && onCar && !byHand ? <Button label={t('selfTest.start')} kind="plain"
          disabled={starting || running} onPress={start} /> : null}
        {read && !('unsupported' in read) && byHand ? <Button label={t('selfTest.takePart')} kind="plain"
          disabled={!!watch} onPress={() => { setAnswered([]); setWatch(n => n + 1); }} /> : null}
        {report ? <Button label={t('selfTest.share')} kind="plain"
          onPress={() => void share(selfTestFile(car, report))} /> : null}
        <Button label={t('crash.refresh')} kind="plain" disabled={!read}
          onPress={() => { setRead(undefined); setRound(r => r + 1); }} />
        <Button label={t('common.close')} kind="plain" onPress={onClose} />
      </View>
    </Panel>
  );
}

const styles = StyleSheet.create({
  buttons: { flexDirection: 'row', gap: 10, flexWrap: 'wrap' },
});
