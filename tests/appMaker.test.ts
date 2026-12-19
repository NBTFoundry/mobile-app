// SPDX-License-Identifier: MPL-2.0
/** Who makes an application of the catalog: NBTFoundry, or another developer (a community one). */
import { issuesUrl, makerOf, sourceUrl } from '../src/store/appMaker';
import type { CatalogApp } from '../src/store/catalog';

const entry = (repo: string, source?: string): CatalogApp => ({ id: 'x', name: 'X', summary: 's', repo, license: 'MPL-2.0',
  category: 'tool', releases: [], ...(source ? { source } : {}) });

it('marks another developer\'s application with its developer, NBTFoundry\'s as its own', () => {
  expect(makerOf(undefined)).toBeUndefined();
  expect(makerOf(entry('NBTFoundry/nf-doom'))).toEqual({ community: false });
  expect(makerOf(entry('NBTFoundry/community-apps', 'mohamaddude1/mdeck-shift')))
    .toEqual({ community: true, developer: 'mohamaddude1', source: 'mohamaddude1/mdeck-shift' });
  // A catalog that does not name the source still says it is a community application.
  expect(makerOf(entry('NBTFoundry/community-apps'))).toEqual({ community: true });
  // NBTFoundry's own code released through the community repository (the examples) is ours.
  expect(makerOf(entry('NBTFoundry/community-apps', 'nbtfoundry/examples'))).toEqual({ community: false });
  // An application released from another developer's own repository is theirs.
  expect(makerOf(entry('someone/nf-clock'))).toEqual({ community: true, developer: 'someone', source: 'someone/nf-clock' });
});

it('leads to the developer\'s repository and issues', () => {
  expect(sourceUrl(entry('NBTFoundry/community-apps', 'avitek-software/nf-aura'))).toBe('https://github.com/avitek-software/nf-aura');
  expect(sourceUrl(entry('NBTFoundry/nf-doom'))).toBe('https://github.com/NBTFoundry/nf-doom');
  expect(issuesUrl('beyondblog/bmw-evo-compass')).toBe('https://github.com/beyondblog/bmw-evo-compass/issues');
});
