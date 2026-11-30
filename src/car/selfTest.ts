// SPDX-License-Identifier: MPL-2.0
/** The car's last self test (NBT Manager's Settings › Self test, docs/self-test.md): read, and
 * shared as a text file. */
import { File, Paths } from 'expo-file-system';
import { readSelfTest } from '../protocol/actions';
import { SELF_TEST_APPS, SELF_TEST_BUTTON, sortedRows, wantsAnswer, type SelfTestReport,
  type SelfTestRow } from '../protocol/selfTest';
import type { CarRecord } from '../store/cars';
import { formatDateTime, t, type Key } from '../i18n';
import { refreshCompanion, tapCompanion } from './companion';
import { describeError } from './messages';
import { act, anyListener, onCarNetwork } from './operations';

export type SelfTestRead = { report: SelfTestReport } | { unsupported: true } | { problem: string };

const GROUPS: Record<string, Key> = {
  manager: 'selfTest.group.manager', native: 'selfTest.group.native', guest: 'selfTest.group.guest',
  module: 'selfTest.group.module', you: 'selfTest.group.you',
};
const CHECKS: Record<string, Key> = {
  release: 'selfTest.check.release', runner: 'selfTest.check.runner', files: 'selfTest.check.files',
  space: 'selfTest.check.space', audio: 'selfTest.check.audio', start: 'selfTest.check.start',
  bridge: 'selfTest.check.bridge',
  screen: 'selfTest.check.screen', sound: 'selfTest.check.sound', status: 'selfTest.check.status',
  cardata: 'selfTest.check.cardata', diag: 'selfTest.check.diag', phone: 'selfTest.check.phone',
  controller: 'selfTest.check.controller', touch: 'selfTest.check.touch',
  plugin: 'selfTest.check.plugin', shim: 'selfTest.check.shim', crash: 'selfTest.check.crash',
  denied: 'selfTest.check.denied',
  policy: 'selfTest.check.policy', obd: 'selfTest.check.obd', codes: 'selfTest.check.codes',
  units: 'selfTest.check.units', swipe: 'selfTest.check.swipe',
};

/** Taking part: how often the pages are read, and for how long at most. */
export const SELF_TEST_WATCH_MS = 1000;
export const SELF_TEST_WATCH_MAX_MS = 5 * 60 * 1000;

/** One round of taking part in a self test the driver started: reads the page of each test
 * application not answered yet and presses its button when it shows one. The applications
 * answered in this round. */
export async function answerSelfTestPages(car: CarRecord, answered: ReadonlySet<string>): Promise<string[]> {
  const now: string[] = [];
  for (const app of SELF_TEST_APPS) {
    if (answered.has(app)) continue;
    const result = await refreshCompanion(car, app);
    if ('page' in result && wantsAnswer(result.page) &&
      (await tapCompanion(car, app, SELF_TEST_BUTTON, '')) === undefined) now.push(app);
  }
  return now;
}

/** "Module: controller"; a group or check this app does not know keeps the car's name. */
export function rowTitle(row: SelfTestRow): string {
  const group = GROUPS[row.group];
  const check = CHECKS[row.check];
  return t('selfTest.rowTitle', { group: group ? t(group) : row.group, check: check ? t(check) : row.check });
}

export const resultLabel = (row: SelfTestRow) =>
  t(row.result === 'fail' ? 'selfTest.failed' : row.result === 'skip' ? 'selfTest.skipped' : 'selfTest.passed');

export function fetchSelfTest(car: CarRecord): Promise<SelfTestRead> {
  return act<SelfTestRead>(car.name, t('selfTest.title'), t('common.connecting'), async id => {
    try {
      return await onCarNetwork(car, async () => {
        const report = await readSelfTest(await anyListener(car));
        if (!report) return { value: { unsupported: true as const }, phase: 'done' as const, detail: t('selfTest.unsupported') };
        return { value: { report }, phase: 'done' as const, detail: t('selfTest.read') };
      }, id);
    } catch (error) {
      const problem = describeError(error);
      return { value: { problem }, phase: 'failed' as const, detail: problem };
    }
  }).then(result => result ?? { problem: t('selfTest.readFailed') });
}

/** The report as text in the phone's language, every check, failures first: a file to share. */
export function selfTestFile(car: CarRecord, report: Exclude<SelfTestReport, { none: true }>): string {
  const lines = [t('selfTest.shareHead', { car: car.name }), t('selfTest.when', { time: formatDateTime(report.time),
    version: report.version }), ''];
  for (const row of sortedRows(report.rows)) {
    lines.push(`${resultLabel(row)}: ${rowTitle(row)}${row.detail ? ` (${row.detail})` : ''}`);
  }
  const file = new File(Paths.cache, `self-test-${Math.floor(Date.now() / 1000)}.txt`);
  file.write(`${lines.join('\n')}\n`);
  return file.uri;
}
