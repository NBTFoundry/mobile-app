// SPDX-License-Identifier: MPL-2.0
/** Bounded IP recognition and the diagnostic-only upload boundary. */
import rules from './rules.json';

const tokens = new RegExp(rules.ipTokenPattern, 'g');
const diagnostics = rules.diagnosticPatterns.map(pattern => new RegExp(pattern));
const sections = new Set(rules.sections);
export const OMITTED_LINE = '[... omitted ...]';

export function isIPAddress(value: string): boolean {
  if (value.length > 100) return false;
  const [address, zone, extra] = value.split('%');
  if (!address || extra !== undefined || (zone !== undefined && !/^[A-Za-z0-9_.-]{1,16}$/.test(zone))) return false;
  const v4 = (v: string) => v.split('.').length === 4 && v.split('.').every(n => /^(0|[1-9][0-9]{0,2})$/.test(n) && Number(n) <= 255);
  if (!address.includes(':')) return zone === undefined && v4(address);
  let v6 = address;
  if (v6.includes('.')) {
    const colon = v6.lastIndexOf(':');
    if (!v4(v6.slice(colon + 1))) return false;
    v6 = `${v6.slice(0, colon + 1)}0:0`;
  }
  const halves = v6.split('::');
  if (halves.length > 2) return false;
  const groups = halves.flatMap(half => half ? half.split(':') : []);
  return groups.every(g => /^[0-9A-Fa-f]{1,4}$/.test(g))
    && (halves.length === 2 ? groups.length < 8 : groups.length === 8);
}

export function containsIP(text: string): boolean {
  return [...text.matchAll(tokens)].some(match => isIPAddress(match[0]));
}

export function scrubIPs(text: string): string {
  return text.replace(tokens, token => isIPAddress(token) ? '<ip>' : token);
}

export function diagnosticLine(line: string): boolean {
  return line.length <= 1024 && (line === '' || sections.has(line) || line === OMITTED_LINE
    || line === '[... truncated ...]' || diagnostics.some(re => re.test(line)));
}

export function filterDiagnostics(body: string): string {
  const result: string[] = [];
  for (const line of body.split('\n')) {
    if (diagnosticLine(line) && !containsIP(line)) result.push(line);
    else if (result.at(-1) !== OMITTED_LINE) result.push(OMITTED_LINE);
  }
  return result.join('\n');
}
