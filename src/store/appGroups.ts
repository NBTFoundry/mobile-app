// SPDX-License-Identifier: MPL-2.0
/** A list of applications by category, once it is long (the car's on the Apps tab, the catalog
 * on Discover): the applications fold under their category's name. No React here: tests use it. */
import type { AppItem } from './appList';
import type { Catalog } from './catalog';

/** The categories the app names. The catalog's `system` is NBT Manager, which no section lists;
 * any other category, and an application the catalog does not list, is `other`. */
export const CATEGORIES = ['tool', 'game', 'emulator', 'other'] as const;
export type Category = (typeof CATEGORIES)[number];
export type AppGroup = { category: Category; items: AppItem[] };

/** A list is long once it holds more applications than this: it then folds by category. */
export const FOLD_OVER = 6;

const known = (category: string | undefined): Category =>
  CATEGORIES.find(c => c === category) ?? 'other';

export const categoryOf = (item: AppItem): Category => known(item.entry?.category);

/** `items` by category: the categories as the catalog first names them, `other` last, each
 * with its applications in the order given. */
export function appGroups(items: AppItem[], catalog: Catalog | undefined): AppGroup[] {
  const order = [...new Set([...(catalog?.apps ?? []).map(a => known(a.category)).filter(c => c !== 'other'), 'other' as const])];
  return order.map(category => ({ category, items: items.filter(item => categoryOf(item) === category) }))
    .filter(group => group.items.length);
}

/** `items` as the catalog lists them; what it does not list keeps its order, after them. */
export function catalogOrder(items: AppItem[], catalog: Catalog | undefined): AppItem[] {
  const ids = (catalog?.apps ?? []).map(a => a.id);
  const at = (item: AppItem) => (ids.includes(item.id) ? ids.indexOf(item.id) : ids.length);
  return items.map((item, index) => ({ item, index })).sort((a, b) => at(a.item) - at(b.item) || a.index - b.index)
    .map(x => x.item);
}

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The applications that hold every word of `query` in their name, id, summary or category's
 * name (`categoryName`: as shown), whatever the case and the accents: those whose name starts
 * with it first, then those whose name holds a word of it, then the others. */
export function searchApps(items: AppItem[], query: string, categoryName: (category: Category) => string): AppItem[] {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  const rank = (item: AppItem): number | undefined => {
    const name = plain(item.name);
    const text = [name, plain(item.id), plain(item.entry?.summary ?? ''), plain(categoryName(categoryOf(item)))].join('\n');
    if (!words.every(word => text.includes(word))) return undefined;
    return name.startsWith(words[0]!) ? 0 : words.some(word => name.includes(word)) ? 1 : 2;
  };
  return items.map(item => ({ item, rank: rank(item) })).filter((x): x is { item: AppItem; rank: number } => x.rank !== undefined)
    .sort((a, b) => a.rank - b.rank).map(x => x.item);
}
