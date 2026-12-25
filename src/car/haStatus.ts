// SPDX-License-Identifier: MPL-2.0
/** What More › Home Assistant says of the forward (haForward.ts): what it does now, when a value
 * last went, the last failure and when, and how often it reads the car and sends. */
import { formatDateTime, formatTime, t, tn, type Key } from '../i18n';
import { HA_POLL_MS, HA_REFRESH_MS, type HaForwardStatus } from './haForward';
import { describeHaError } from './messages';

const WAITING: Record<NonNullable<HaForwardStatus['waiting']>, Key> = {
  off: 'ha.statusOff', link: 'ha.statusLink', app: 'ha.statusApp',
};
const CAR: Record<NonNullable<HaForwardStatus['car']>, Key> = {
  off: 'ha.statusCarOff', unsupported: 'ha.statusCarNone', problem: 'ha.statusCarProblem',
  locked: 'ha.statusCarLocked',
};

/** The time with its seconds when it was today, else the date with it. */
export const haClock = (ms: number, now = Date.now()): string =>
  (new Date(ms).toDateString() === new Date(now).toDateString() ? formatTime(ms) : formatDateTime(ms));

/** What the forward does now, when a value last went, what failed last and whether it waits. */
export function haStatusLines(status: HaForwardStatus, now = Date.now()): string[] {
  const lines = [t(status.waiting ? WAITING[status.waiting] : status.car ? CAR[status.car] : 'ha.statusReading')];
  if (status.lastSentAt) lines.push(tn('ha.sent', status.sent, { time: haClock(status.lastSentAt, now) }));
  else if (status.waiting !== 'off') lines.push(t('ha.sentNone'));
  const failed = status.lastError;
  if (failed) lines.push(t('ha.lastError', { time: haClock(failed.at, now), reason: describeHaError(failed.code, failed.status) }));
  if (status.error) lines.push(t('ha.retrying'));
  return lines;
}

/** The one line of the notification shown while the forward goes on in the background. */
export function haNotice(status: HaForwardStatus, car: string): string {
  if (status.waiting) return t('ha.noticeWaiting', { car });
  if (status.error) return describeHaError(status.error, status.errorStatus);
  return status.car ? t(CAR[status.car]) : t('ha.noticeSending', { car });
}

/** How often the car is read and its values sent. */
export const haInterval = (): string => t('ha.interval', { seconds: HA_POLL_MS / 1000, minutes: HA_REFRESH_MS / 60_000 });
