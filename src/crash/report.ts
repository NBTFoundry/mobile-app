// SPDX-License-Identifier: MPL-2.0
/** Crash report rules, UTF-8 helpers, and strict structural/privacy validation. */
import rulesData from './rules.json';
import { containsIP, diagnosticLine } from './privacy';

export type HeaderRule = {
  required: boolean;
  maxLen: number;
  pattern: string;
};

export type ScrubRule = {
  id: string;
  pattern: string;
  flags: string;
  replace: string;
};

export type RejectRule = {
  id: string;
  pattern: string;
  flags: string;
};

export type CrashRules = {
  version: number;
  acceptedRevisions: number[];
  maxBytes: number;
  title: string;
  headers: Record<string, HeaderRule>;
  versionPattern: string;
  testVersionPattern: string;
  sections: string[];
  scrub: ScrubRule[];
  reject: RejectRule[];
  ipTokenPattern: string;
  diagnosticPatterns: string[];
};

export const CRASH_RULES: CrashRules = rulesData;

type CompiledHeader = {
  required: boolean;
  maxLen: number;
  re: RegExp;
};

const compiledHeaders = new Map<string, CompiledHeader>(
  Object.entries(CRASH_RULES.headers).map(([key, rule]) => [
    key,
    { required: rule.required, maxLen: rule.maxLen, re: new RegExp(rule.pattern) },
  ]),
);

const RELEASE_VERSION_RE = new RegExp(CRASH_RULES.versionPattern);
const TEST_VERSION_RE = new RegExp(CRASH_RULES.testVersionPattern);
const KNOWN_SECTIONS = new Set(CRASH_RULES.sections);

export const SCRUB_REGEXES = CRASH_RULES.scrub.map(rule => ({
  ...rule,
  re: new RegExp(rule.pattern, rule.flags),
}));

export const REJECT_REGEXES = CRASH_RULES.reject.map(rule => ({
  ...rule,
  re: new RegExp(rule.pattern, rule.flags.replace(/g/g, '')),
}));

/** True when `cp` is an allowed character in a crash report (printable, tab, LF, non-C1 Unicode). */
export function isAllowedCodePoint(cp: number): boolean {
  if (cp === 0x09 || cp === 0x0a) return true;
  if (cp < 0x20 || cp === 0x7f) return false;
  if (cp >= 0x80 && cp <= 0x9f) return false;
  if (cp >= 0xd800 && cp <= 0xdfff) return false;
  if (cp === 0xfffd) return false;
  return true;
}

/** Counts UTF-8 bytes of `text` without allocating. */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** Encodes `text` as UTF-8 bytes (replaces lone surrogates with U+FFFD if any). */
export function encodeUtf8(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let cp = text.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i++;
      } else {
        cp = 0xfffd;
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      cp = 0xfffd;
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }
  return Uint8Array.from(out);
}

/** Strips invalid code points / disallowed control chars and normalizes CRLF/CR to LF. */
export function stripControlChars(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, '\n');
  let out = '';
  for (const ch of normalized) {
    const cp = ch.codePointAt(0)!;
    if (isAllowedCodePoint(cp)) out += ch;
  }
  return out;
}

export type ParsedReport = {
  headers: Map<string, string>;
  headerLines: { key: string; value: string }[];
  body: string;
};

/** Parses `title\nHeader: value\n...\n\nbody` without mutating text; returns null if malformed. */
export function parseReport(text: string): ParsedReport | null {
  const titlePrefix = `${CRASH_RULES.title}\n`;
  if (!text.startsWith(titlePrefix)) return null;
  const blank = text.indexOf('\n\n', titlePrefix.length - 1);
  if (blank < 0) return null;
  const headerBlock = text.slice(titlePrefix.length, blank);
  const body = text.slice(blank + 2);
  if (!headerBlock) return null;
  const headers = new Map<string, string>();
  const headerLines: { key: string; value: string }[] = [];
  for (const line of headerBlock.split('\n')) {
    const sep = line.indexOf(': ');
    if (sep <= 0) return null;
    const key = line.slice(0, sep);
    const value = line.slice(sep + 2);
    if (headers.has(key)) return null;
    headers.set(key, value);
    headerLines.push({ key, value });
  }
  return { headers, headerLines, body };
}

export type ValidateOptions = {
  requireScrubbed?: boolean;
  allowedApps?: ReadonlySet<string>;
  testMode?: boolean;
};

export type ValidationResult =
  | { ok: true; app: string; version: string; report: string; ended: string }
  | { ok: false; reason: string };

/** Checks size, character safety, headers, sections, app/version, and residual PII. */
export function validateReport(text: string, opts: ValidateOptions = {}): ValidationResult {
  if (utf8ByteLength(text) > CRASH_RULES.maxBytes) return { ok: false, reason: 'too-large' };
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    if (!isAllowedCodePoint(cp)) return { ok: false, reason: 'bad-chars' };
    if (cp >= 0x10000) i++;
  }
  const parsed = parseReport(text);
  if (!parsed) return { ok: false, reason: 'bad-format' };

  for (const [key, value] of parsed.headers) {
    const rule = compiledHeaders.get(key);
    if (!rule) return { ok: false, reason: 'unknown-header' };
    if (value.length > rule.maxLen || !rule.re.test(value)) return { ok: false, reason: 'bad-header' };
  }
  for (const [key, rule] of compiledHeaders) {
    if (rule.required && !parsed.headers.has(key)) return { ok: false, reason: 'missing-header' };
  }
  if (opts.requireScrubbed && !parsed.headers.has('Scrubbed')) return { ok: false, reason: 'not-scrubbed' };

  const revision = parsed.headers.get('Scrubbed');
  if (revision && !CRASH_RULES.acceptedRevisions.some(r => revision.startsWith(`${r} (`))) return { ok: false, reason: 'scrub-version' };

  const app = parsed.headers.get('Application')!;
  const version = parsed.headers.get('Version')!;
  const report = parsed.headers.get('Report')!;
  const ended = parsed.headers.get('Ended')!;

  if (!RELEASE_VERSION_RE.test(version) && !(opts.testMode && TEST_VERSION_RE.test(version))) {
    return { ok: false, reason: 'bad-version' };
  }
  if (opts.allowedApps && !opts.allowedApps.has(app) && !(opts.testMode && app === 'test')) {
    return { ok: false, reason: 'unknown-app' };
  }

  const firstBodyNl = parsed.body.indexOf('\n');
  const firstBodyLine = firstBodyNl >= 0 ? parsed.body.slice(0, firstBodyNl) : parsed.body;
  if (!KNOWN_SECTIONS.has(firstBodyLine)) return { ok: false, reason: 'bad-section' };

  if (containsIP(text)) return { ok: false, reason: 'residual-ip' };
  if (parsed.body.split('\n').some(line => !diagnosticLine(line))) return { ok: false, reason: 'unsafe-line' };

  for (const rule of REJECT_REGEXES) {
    if (rule.re.test(text)) return { ok: false, reason: `residual-${rule.id}` };
  }

  return { ok: true, app, version, report, ended };
}
