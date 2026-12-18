// SPDX-License-Identifier: MPL-2.0
/** What the Apps and Discover tabs show of their lists. Which category folders are open: the
 * car's (Apps) are open until folded, and the phone keeps that (preferences); the catalog's
 * (Discover) are folded until opened, and fold again when the app closes. And what each tab
 * searches for, until the app closes: it is still there when coming back from an application's
 * page. */
import { useSyncExternalStore } from 'react';
import type { Category } from './appGroups';
import { keepFolded, usePreferences } from './preferences';

export type FoldSection = 'car' | 'discover';

const opened = new Set<Category>();
const listeners = new Set<() => void>();
let changes = 0;
const queries = { apps: '', discover: '' };

const changed = () => {
  changes += 1;
  listeners.forEach(listener => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useFolds(): { open: (section: FoldSection, category: Category) => boolean;
  toggle: (section: FoldSection, category: Category) => void } {
  const { folded } = usePreferences();
  useSyncExternalStore(subscribe, () => changes);
  return {
    open: (section, category) => (section === 'car' ? !folded.includes(category) : opened.has(category)),
    toggle: (section, category) => {
      if (section === 'car') {
        void keepFolded(folded.includes(category) ? folded.filter(c => c !== category) : [...folded, category]);
        return;
      }
      if (!opened.delete(category)) opened.add(category);
      changed();
    },
  };
}

/** A tab's search and how to change it. */
export function useAppQuery(tab: keyof typeof queries): [string, (next: string) => void] {
  useSyncExternalStore(subscribe, () => changes);
  return [queries[tab], next => {
    queries[tab] = next;
    changed();
  }];
}
