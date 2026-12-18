// SPDX-License-Identifier: MPL-2.0
/** A section of the Apps tab by category, once it is long: its applications fold under their
 * category's name. No React here: tests use it. */
import type { AppItem } from './appList';
import type { Catalog } from './catalog';

/** The categories the app names. The catalog's `system` is NBT Manager, which no section lists;
 * any other category, and an application the catalog does not list, is `other`. */
export const CATEGORIES = ['tool', 'game', 'emulator', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];
export type AppGroup = { category: Category; items: AppItem[] };

/** A section folds once it holds more applications than this, in two categories or more. */
export const FOLD_OVER = 6;

const known = (category: string | undefined): Category =>
  CATEGORIES.find(c => c === category) ?? 'other';

export const categoryOf = (item: AppItem): Category => known(item.entry?.category);

/** `items` by category: the categories as the catalog first names them, `other` last, each
 * with its applications in the order given. Undefined for a section short enough to stay one
 * list. */
export function appGroups(items: AppItem[], catalog: Catalog | undefined): AppGroup[] | undefined {
  if (items.length <= FOLD_OVER) return undefined;
  const order = [...new Set([...(catalog?.apps ?? []).map(a => known(a.category)).filter(c => c !== 'other'), 'other' as const])];
  const groups = order.map(category => ({ category, items: items.filter(item => categoryOf(item) === category) }))
    .filter(group => group.items.length);
  return groups.length > 1 ? groups : undefined;
}
