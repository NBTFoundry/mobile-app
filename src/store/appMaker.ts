// SPDX-License-Identifier: MPL-2.0
/** Who makes an application of the catalog: NBTFoundry, or another developer. Community
 * applications are built and signed by NBTFoundry/community-apps from their developer's own
 * repository (the catalog's `source`); their problems go to that developer. An application the
 * catalog does not list is nobody's here. No React here: tests use it. */
import type { CatalogApp } from './catalog';

export const COMMUNITY_REPO = 'NBTFoundry/community-apps';
const OURS = 'nbtfoundry';

export type AppMaker =
  | { community: false }
  /** `developer`: the GitHub owner of `source`, its repository (`owner/name`); both unknown
   * when the catalog does not say. */
  | { community: true; developer?: string; source?: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function makerOf(entry: CatalogApp | undefined): AppMaker | undefined {
  if (!entry) return undefined;
  const community = same(entry.repo, COMMUNITY_REPO);
  // An application released from its own repository comes from it.
  const source = entry.source ?? (community ? undefined : entry.repo);
  const developer = source?.split('/')[0];
  if (developer ? same(developer, OURS) : !community) return { community: false };
  return { community: true, ...(developer && source ? { developer, source } : {}) };
}

/** Where the application's code is: its developer's repository, else the one it is released from. */
export const sourceUrl = (entry: CatalogApp): string => `https://github.com/${entry.source ?? entry.repo}`;

/** Where its developer takes reports of its problems. */
export const issuesUrl = (source: string): string => `https://github.com/${source}/issues`;
