// SPDX-License-Identifier: MPL-2.0
/** A bug report's rules, shared with the intake (the `bug` object of crash/rules.json), and what
 * is masked before anything is kept or sent. */
import rulesData from '../crash/rules.json';
import { scrubIPs } from '../crash/privacy';
import { CRASH_RULES, SCRUB_REGEXES, stripControlChars, utf8ByteLength, type HeaderRule } from '../crash/report';
import { takeTail } from '../crash/scrub';

export const BUG_RULES = rulesData.bug;
export const LOG_NAMES = ['manager', 'system', 'app', 'crash', 'phone'] as const;
export type LogName = (typeof LOG_NAMES)[number];
/** The longest description, in characters: its report stays under the intake's size with room for the headers. */
export const DESCRIPTION_MAX = 4000;
export const CONTACT_MAX = BUG_RULES.headers.Contact.maxLen;
/** A log longer than this is read from its end only. */
const RAW_LOG_CHARS = 4 * BUG_RULES.maxLogBytes;
const TRUNCATED = '[... truncated ...]\n';

const headers = new Map<string, HeaderRule & { re: RegExp }>(
  Object.entries(BUG_RULES.headers).map(([key, rule]) => [key, { ...rule, re: new RegExp(rule.pattern) }]));
const REFUSED = new Set(CRASH_RULES.reject.map(rule => rule.id));
/** What the intake masks again in every text: MAC and IP addresses, VINs. */
const ADDRESS_RULES = SCRUB_REGEXES.filter(rule => REFUSED.has(rule.id));

export const isReportId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
/** What the sender quotes when asking about a report. */
export const reportCode = (id: string) => `BR-${id.slice(0, 8).toUpperCase()}`;

/** A log as it is sent: addresses, identifiers, names, secrets and user file names masked with
 * the crash reports' patterns, its newest lines when it is too long. */
export function maskLog(raw: string): string {
  let text = stripControlChars(raw.length > RAW_LOG_CHARS ? raw.slice(-RAW_LOG_CHARS) : raw);
  text = scrubIPs(text);
  for (const rule of SCRUB_REGEXES) text = text.replace(rule.re, rule.replace);
  if (raw.length > RAW_LOG_CHARS || utf8ByteLength(text) > BUG_RULES.maxLogBytes) {
    text = TRUNCATED + takeTail(text, BUG_RULES.maxLogBytes - TRUNCATED.length);
  }
  return text;
}

/** The sender's own words: only addresses and VINs are masked. */
export function maskDescription(raw: string): string {
  let text = scrubIPs(stripControlChars(raw).slice(0, DESCRIPTION_MAX));
  for (const rule of ADDRESS_RULES) text = text.replace(rule.re, rule.replace);
  return text.trim();
}

/** Why the intake would refuse this report; '' when it would take it (bug.go, checkBugReport). */
export function checkReport(text: string, id: string): string {
  if (utf8ByteLength(text) > BUG_RULES.maxReportBytes) return 'too-large';
  const title = `${BUG_RULES.title}\n`;
  const blank = text.indexOf('\n\n');
  if (!text.startsWith(title) || blank < title.length) return 'bad-format';
  const seen = new Map<string, string>();
  for (const line of text.slice(title.length, blank).split('\n')) {
    const at = line.indexOf(': ');
    if (at <= 0 || seen.has(line.slice(0, at))) return 'bad-format';
    const key = line.slice(0, at), value = line.slice(at + 2);
    const rule = headers.get(key);
    if (!rule) return 'unknown-header';
    if ([...value].length > rule.maxLen || !rule.re.test(value)) return 'bad-header';
    seen.set(key, value);
  }
  for (const [key, rule] of headers) if (rule.required && !seen.has(key)) return 'missing-header';
  if (seen.get('Report') !== id) return 'bad-report-id';
  return text.slice(blank + 2).trim() ? '' : 'no-description';
}

/** What a picture is, from its first bytes; undefined when the intake stores no such file. */
export function imageKind(bytes: Uint8Array): { ext: string; type: string } | undefined {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length < 12) return undefined;
  if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG') return { ext: 'png', type: 'image/png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { ext: 'jpg', type: 'image/jpeg' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { ext: 'webp', type: 'image/webp' };
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (['heic', 'heix', 'hevc', 'heif', 'mif1', 'msf1'].includes(brand)) return { ext: 'heic', type: 'image/heic' };
    if (brand === 'avif') return { ext: 'avif', type: 'image/avif' };
  }
  return undefined;
}
