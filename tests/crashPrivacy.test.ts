// SPDX-License-Identifier: MPL-2.0
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isIPAddress } from '../src/crash/privacy';
import ipCases from '../src/crash/vectors/ips.json';
import { scrubReport } from '../src/crash/scrub';
import { validateReport } from '../src/crash/report';

const raw = readFileSync(join(__dirname, '../src/crash/vectors/scrub/basic-app.in.txt'), 'utf8');

it.each(["phone 'Alice Smith Phone' 02:11:22:33:44:55 is CONNECTED over Bluetooth", 'name=Alice Smith',
  'peer fdab::cdef', 'peer ::dead', 'peer fd00::', 'unknown free text Alice Smith'])('discards unsafe text: %s', line => {
  const report = scrubReport(`${raw}\n${line}\n`, '0.4.0');
  expect(report).not.toBeNull();
  expect(report).not.toContain('Alice');
  expect(report).not.toContain('Smith');
  expect(report).not.toContain('peer ');
  expect(report).toContain('pc=0x0803e8dc');
  expect(report).toContain('(R_DrawColumn+0x1c)');
});

it('refuses the old privacy revision', () => {
  const report = scrubReport(raw, '0.4.0')!;
  expect(validateReport(report.replace(/Scrubbed: \d+/, 'Scrubbed: 1'), { requireScrubbed: true }).ok).toBe(false);
});

it.each(ipCases)('recognizes IP $value', ({ value, valid }) => { expect(isIPAddress(value)).toBe(valid); });
