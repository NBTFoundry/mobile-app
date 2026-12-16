// SPDX-License-Identifier: MPL-2.0
/** Phone-side crash report scrubber and size-capper, matching Crash-Intake's rules.json. */
import {
  CRASH_RULES,
  SCRUB_REGEXES,
  encodeUtf8,
  parseReport,
  stripControlChars,
  utf8ByteLength,
  validateReport,
} from './report';
import { filterDiagnostics, scrubIPs } from './privacy';
import { toHex } from '../protocol/bytes';
import { sha256 } from '../protocol/sha256';

const SYSTEM_LOG_SECTION = "\nThe system log's newest fault lines (sloginfo, any process):\n";
const TRUNCATION_MARKER = '\n[... truncated ...]\n';

/** Longest UTF-8 valid prefix of `text` fitting within `maxBytes`, trimmed at a newline if possible. */
function takeHead(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return '';
  let bytes = 0;
  let end = 0;
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    const step = cp >= 0x10000 ? 2 : 1;
    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end = i + step;
    if (step === 2) i++;
  }
  const slice = text.slice(0, end);
  const nl = slice.lastIndexOf('\n');
  return nl >= 0 ? slice.slice(0, nl + 1) : slice;
}

/** Longest UTF-8 valid suffix of `text` fitting within `maxBytes`, trimmed after a newline if possible. */
export function takeTail(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return '';
  let bytes = 0;
  let start = text.length;
  for (let i = text.length - 1; i >= 0; i--) {
    const code = text.charCodeAt(i);
    let step = 1;
    let cp = code;
    if (code >= 0xdc00 && code <= 0xdfff && i > 0) {
      const high = text.charCodeAt(i - 1);
      if (high >= 0xd800 && high <= 0xdbff) {
        cp = 0x10000 + ((high - 0xd800) << 10) + (code - 0xdc00);
        step = 2;
      }
    }
    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    start = i - step + 1;
    if (step === 2) i--;
  }
  const slice = text.slice(start);
  const nl = slice.indexOf('\n');
  return nl >= 0 && nl + 1 < slice.length ? slice.slice(nl + 1) : slice;
}

/** Drops the middle of the main output while keeping headers, head, tail, and system fault lines. */
function fitToLimit(headerBlock: string, body: string): string | null {
  const full = `${headerBlock}\n${body}`;
  if (utf8ByteLength(full) <= CRASH_RULES.maxBytes) return full;

  const firstNl = body.indexOf('\n');
  const firstLine = firstNl >= 0 ? body.slice(0, firstNl) : body;
  const hasSection = CRASH_RULES.sections.includes(firstLine) && firstNl >= 0;
  const prefix = hasSection ? `${headerBlock}\n${firstLine}\n` : `${headerBlock}\n`;
  const content = hasSection ? body.slice(firstNl + 1) : body;

  const sysIdx = content.indexOf(SYSTEM_LOG_SECTION);
  let main = content;
  let suffix = '';
  if (sysIdx >= 0 && utf8ByteLength(content.slice(sysIdx)) <= 8192) {
    main = content.slice(0, sysIdx);
    suffix = content.slice(sysIdx);
  }

  let budget = CRASH_RULES.maxBytes - utf8ByteLength(prefix) - utf8ByteLength(suffix);
  const markerBytes = utf8ByteLength(TRUNCATION_MARKER);
  if (budget <= markerBytes && suffix) {
    suffix = '';
    main = content;
    budget = CRASH_RULES.maxBytes - utf8ByteLength(prefix);
  }
  const usable = budget - markerBytes;
  if (usable <= 0) return null;

  const headBudget = Math.floor(usable * 0.25);
  const head = takeHead(main, headBudget);
  const remainingBudget = usable - utf8ByteLength(head);
  const tail = takeTail(main.slice(head.length), remainingBudget);
  return `${prefix}${head}${TRUNCATION_MARKER}${tail}${suffix}`;
}

export type ScrubOptions = {
  testMode?: boolean;
  /** The phone's own tag for this car (`phoneCarTag`), for reports from a manager that names no car id. */
  phoneTag?: string;
};

const tagOf = (text: string) => toHex(sha256(encodeUtf8(text))).slice(0, 16);

/** The tag sent for a car whose manager names a `Car ID`: a hash, never the id itself. */
export const carTag = (carId: string) => `car-${tagOf(`nbt-crash-tag/car\n${carId}`)}`;

/** The phone's tag for one of its cars: random per phone (`key`) and per paired car, nothing about the car. */
export const phoneCarTag = (key: string, phoneCarId: string) => `phone-${tagOf(`nbt-crash-tag/phone\n${key}\n${phoneCarId}`)}`;

const CAR_ID = /^[0-9a-f]{32}$/;

/** Scrubs `raw` crash report text and verifies it satisfies all upload rules; null if unusable. */
export function scrubReport(raw: string, phoneVersion: string, opts: ScrubOptions = {}): string | null {
  const cleaned = stripControlChars(raw);
  const parsed = parseReport(cleaned);
  if (!parsed) return null;

  const keptHeaders: string[] = [CRASH_RULES.title];
  for (const { key, value } of parsed.headerLines) {
    if (key === 'Scrubbed' || key === 'Car tag') continue;
    if (Object.hasOwn(CRASH_RULES.headers, key)) keptHeaders.push(`${key}: ${value}`);
  }
  // The car's id never leaves the phone: only its hash, or the phone's own tag for older managers.
  const carId = parsed.headers.get('Car ID');
  const tag = carId && CAR_ID.test(carId) ? carTag(carId) : opts.phoneTag;
  if (tag) keptHeaders.push(`Car tag: ${tag}`);
  keptHeaders.push(`Scrubbed: ${CRASH_RULES.version} (phone app ${phoneVersion})`);
  const headerBlock = `${keptHeaders.join('\n')}\n`;

  let body = scrubIPs(parsed.body);
  for (const rule of SCRUB_REGEXES) {
    body = body.replace(rule.re, rule.replace);
  }

  body = filterDiagnostics(body);
  const candidate = fitToLimit(headerBlock, body);
  if (!candidate) return null;
  const check = validateReport(candidate, { requireScrubbed: true, testMode: opts.testMode });
  return check.ok ? candidate : null;
}
