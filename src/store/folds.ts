// SPDX-License-Identifier: MPL-2.0
/** Which category folders of the Apps tab are open. On the car they are open until folded, and
 * the phone keeps that (preferences); what can be added is folded until opened, and folds again
 * when the app closes. */
import { useSyncExternalStore } from 'react';
import type { Category } from './appGroups';
import { keepFolded, usePreferences } from './preferences';

export type FoldSection = 'car' | 'more';

const opened = new Set<Category>();
const listeners = new Set<() => void>();
let changes = 0;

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
      changes += 1;
      listeners.forEach(listener => listener());
    },
  };
}
