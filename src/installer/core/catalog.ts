// SPDX-License-Identifier: MPL-2.0
export type InstallerCore = { version: string; sequence: number; host: number; prerelease: boolean;
  url: string; size: number; sha256: string };
export function parseInstallerCores(raw: unknown): InstallerCore[] {
  if (!Array.isArray(raw) || raw.length > 64) return [];
  return raw.flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const r = value as Record<string, unknown>;
    if (typeof r.version !== 'string' || !/^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/.test(r.version)
      || !Number.isSafeInteger(r.sequence) || (r.sequence as number) < 1
      || !Number.isSafeInteger(r.host) || (r.host as number) < 1 || (r.host as number) > 16
      || typeof r.prerelease !== 'boolean' || !Number.isSafeInteger(r.size)
      || (r.size as number) < 401 || (r.size as number) > 2 * 1024 * 1024
      || typeof r.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(r.sha256)
      || r.url !== `https://github.com/NBTFoundry/installer/releases/download/v${r.version}/nbt-installer-core-${r.version}.nbtc`) return [];
    const parts = r.version.split('.').map(Number);
    if (r.sequence !== parts[0]! * 1000000 + parts[1]! * 1000 + parts[2]!) return [];
    return [r as InstallerCore];
  });
}
export function chooseCore(entries: InstallerCore[], betas: boolean, host: number, floor: number): InstallerCore | undefined {
  const compatible = entries.filter(e => e.host === host && e.sequence >= floor);
  const eligible = betas ? compatible : compatible.filter(e => !e.prerelease);
  const pool = eligible.length ? eligible : (!betas && !entries.some(e => e.host === host && !e.prerelease) ? compatible : []);
  return pool.sort((a, b) => b.sequence - a.sequence)[0];
}
