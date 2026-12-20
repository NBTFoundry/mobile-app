// SPDX-License-Identifier: MPL-2.0
/** The report itself: a title, headers the intake checks one by one, and the sender's words. */
import { CRASH_RULES } from '../crash/report';
import { PLATFORM_ID } from '../protocol/platform';
import { BUG_RULES, CONTACT_MAX, checkReport, maskDescription } from './rules';

/** The header an intake from before it refuses (send.ts sends the report again without it). */
export const UNIT_HEADER = 'Head unit';

/** What the report is about: this app, NBT Manager on the car, installing it, or an application. */
export type About = { kind: 'phone' | 'manager' | 'install' } | { kind: 'app'; app: string };

export type ReportDetails = {
  id: string;
  about: About;
  description: string;
  contact?: string;
  /** The files sent with it, as the intake stores them (`manager.log`, `image-1.png`). */
  files: string[];
  /** NBT Manager on the selected car, when the phone has read it. */
  manager?: string;
  /** The car's head unit (src/protocol/platform.ts), when known: the triage labels the original NBT's. */
  unit?: string;
  link: 'wifi' | 'usb' | 'none';
};

/** This phone and app, read by the caller (React Native's Platform, the native module). */
export type PhoneFacts = {
  appVersion: string;
  platform: 'android' | 'ios';
  /** "14" on Android, "18.1" on iOS. */
  system?: string;
  /** Maker and model on Android, iPhone or iPad on iOS. */
  device?: string;
  language: string;
};

const ABOUT: Record<Exclude<About['kind'], 'app'>, string> = { phone: 'phone app', manager: 'NBT Manager', install: 'installation' };

const words = (text: string, allowed: RegExp, count: number, length: number) =>
  text.replace(allowed, ' ').split(' ').filter(Boolean).slice(0, count).map(word => word.slice(0, length)).join(' ');

/** A contact as one line: nothing else is changed, an email address stays. */
export const cleanContact = (raw: string) => [...raw.replace(/[\x00-\x1f\x7f-\x9f]+/g, ' ').trim()].slice(0, CONTACT_MAX).join('');

/** The report's text, or undefined when a part of it does not fit the rules (nothing is sent then). */
export function composeReport(details: ReportDetails, phone: PhoneFacts): string | undefined {
  const lines = [BUG_RULES.title, `Report: ${details.id}`, `Phone app: ${phone.appVersion} (${phone.platform})`];
  const system = words(phone.system ?? '', /[^A-Za-z0-9.]+/g, 1, 16);
  if (system) lines.push(`System: ${phone.platform === 'ios' ? 'iOS' : 'Android'} ${system}`);
  const device = words(phone.device ?? '', /[^A-Za-z0-9._+-]+/g, 6, 31);
  if (device) lines.push(`Device: ${device}`);
  if (/^[a-z]{2}$/.test(phone.language)) lines.push(`Language: ${phone.language}`);
  lines.push(`About: ${details.about.kind === 'app' ? `app ${details.about.app}` : ABOUT[details.about.kind]}`);
  if (details.manager) lines.push(`NBT Manager: ${details.manager}`);
  if (details.unit && PLATFORM_ID.test(details.unit)) lines.push(`${UNIT_HEADER}: ${details.unit}`);
  lines.push(`Link: ${details.link}`);
  const contact = cleanContact(details.contact ?? '');
  if (contact) lines.push(`Contact: ${contact}`);
  if (details.files.length) lines.push(`Files: ${details.files.join(' ')}`);
  lines.push(`Masked: ${CRASH_RULES.version}`);
  const text = `${lines.join('\n')}\n\n${maskDescription(details.description)}\n`;
  return checkReport(text, details.id) ? undefined : text;
}
