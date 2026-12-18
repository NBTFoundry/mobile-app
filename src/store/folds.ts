// SPDX-License-Identifier: MPL-2.0
/** What the Apps tab shows of its lists. Which category folders are open: on the car they are
 * open until folded, and the phone keeps that (preferences); what can be added is folded until
 * opened, and folds again when the app closes. And what is searched for, until the app closes:
 * it is still there when coming back from an application's page. */
import { useSyncExternalStore } from 'react';
import type { Category } from './appGroups';
import { keepFolded, usePreferences } from './preferences';

export type FoldSection = 'car' | 'more';

const opened = new Set<Category>();
const listeners = new Set<() => void>();
let changes = 0;
let query = '';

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

/** The Apps tab's search and how to change it. */
export function useAppQuery(): [string, (next: string) => void] {
  useSyncExternalStore(subscribe, () => changes);
  return [query, next => {
    query = next;
    changed();
  }];
}
