// SPDX-License-Identifier: MPL-2.0
/**
 * The app's languages. Automatic follows the phone's language and shows English
 * for one the app does not have (Dutch, Slovak, ...); the Language row chooses one
 * (ui/LanguageRow.tsx, store/preferences.ts). No React Native here: tests use it.
 */
import { useSyncExternalStore } from 'react';
import { cs, csFew } from './cs';
import { de } from './de';
import { en } from './en';
import { es } from './es';
import { fr } from './fr';
import { it } from './it';
import { ja } from './ja';
import { ko } from './ko';
import { pl, plFew } from './pl';
import { pt } from './pt';
import { ru, ruFew } from './ru';
import { zh } from './zh';
import { zhTW } from './zhTW';

export type Key = keyof typeof en;
/** Every language has exactly English's keys. */
export type Messages = Record<Key, string>;
/** Keys with a `.one` and an `.other` form. */
export type CountKey = { [K in Key]: K extends `${infer Base}.one` ? Base : never }[Key];
/** A count's third form, in the languages that have one (2 to 4). */
export type Few = Record<`${CountKey}.few`, string>;
export type Params = Record<string, string | number>;

export const LANGUAGES = ['en', 'fr', 'de', 'it', 'es', 'zh', 'ja', 'cs', 'pl', 'pt', 'ru', 'ko', 'zh-TW'] as const;
export type Language = (typeof LANGUAGES)[number];
export type Choice = Language | 'auto';

/** Each language by its own name, the same in every language. */
export const LANGUAGE_NAMES: Record<Language, string> = {
  en: 'English', fr: 'Français', de: 'Deutsch', it: 'Italiano', es: 'Español', zh: '简体中文', ja: '日本語',
  cs: 'Čeština', pl: 'Polski', pt: 'Português', ru: 'Русский', ko: '한국어', 'zh-TW': '繁體中文（台灣）',
};

const CATALOGS: Record<Language, Messages> = {
  en, fr, de, it, es, zh, ja, cs, pl, pt, ru, ko, 'zh-TW': zhTW,
};
const FEW: Partial<Record<Language, Few>> = { cs: csFew, pl: plFew, ru: ruFew };
/** For dates and times. */
const LOCALES: Record<Language, string> = {
  en: 'en', fr: 'fr', de: 'de', it: 'it', es: 'es', zh: 'zh-CN', ja: 'ja',
  cs: 'cs', pl: 'pl', pt: 'pt-PT', ru: 'ru', ko: 'ko', 'zh-TW': 'zh-TW',
};

/** The app's language for a system locale ("fr_FR", "zh-Hant-TW", "nl-NL"). */
export function languageFor(locale: string | null | undefined): Language {
  const [code = '', ...rest] = (locale ?? '').toLowerCase().split(/[-_]/);
  // Traditional characters: by script, else by region (Taiwan, Hong Kong, Macau).
  if (code === 'zh' && !rest.includes('hans') && ['hant', 'tw', 'hk', 'mo'].some(part => rest.includes(part))) return 'zh-TW';
  return (LANGUAGES as readonly string[]).includes(code) ? code as Language : 'en';
}

export function isChoice(value: unknown): value is Choice {
  return value === 'auto' || (LANGUAGES as readonly unknown[]).includes(value);
}

let system: Language = 'en';
let choice: Choice = 'auto';
let shown: Language = 'en';
const listeners = new Set<() => void>();

function apply(): void {
  const next = choice === 'auto' ? system : choice;
  if (next === shown) return;
  shown = next;
  listeners.forEach(listener => listener());
}

/** The phone's language, as the app has it. */
export function setSystemLocale(locale: string | null | undefined): void {
  system = languageFor(locale);
  apply();
}

export function setChoice(next: Choice): void {
  choice = next;
  apply();
}

export const currentChoice = (): Choice => choice;
export const currentLanguage = (): Language => shown;
export const systemLanguage = (): Language => system;

/** Re-renders when the language shown changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(listener => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, currentLanguage);
}

function fill(text: string, params?: Params): string {
  return params ? text.replace(/\{(\w+)\}/g, (whole, name: string) =>
    (name in params ? String(params[name]) : whole)) : text;
}

/** `key` in the language shown, with its `{name}`s filled. */
export function t(key: Key, params?: Params): string {
  return fill(CATALOGS[shown][key] ?? en[key], params);
}

type Form = 'one' | 'few' | 'other';

/** A count's form (whole numbers): French uses the singular for 0 and 1, Czech, Polish and Russian
 * have a third one; Chinese, Japanese and Korean have one, written twice. */
function form(count: number): Form {
  const ten = count % 10, hundred = count % 100;
  const few = ten >= 2 && ten <= 4 && !(hundred >= 12 && hundred <= 14);
  switch (shown) {
    case 'fr': return count <= 1 ? 'one' : 'other';
    case 'cs': return count === 1 ? 'one' : count >= 2 && count <= 4 ? 'few' : 'other';
    case 'pl': return count === 1 ? 'one' : few ? 'few' : 'other';
    case 'ru': return ten === 1 && hundred !== 11 ? 'one' : few ? 'few' : 'other';
    default: return count === 1 ? 'one' : 'other';
  }
}

export function tn(key: CountKey, count: number, params?: Params): string {
  const which = form(count), few = FEW[shown];
  if (which === 'few' && few) return fill(few[`${key}.few`], { count, ...params });
  return t(`${key}.${which === 'one' ? 'one' : 'other'}` as Key, { count, ...params });
}

export const formatDateTime = (ms: number) => new Date(ms).toLocaleString(LOCALES[shown]);
export const formatDate = (ms: number) => new Date(ms).toLocaleDateString(LOCALES[shown]);
export const formatTime = (ms: number) => new Date(ms).toLocaleTimeString(LOCALES[shown]);
/** Short, for a status line: the time when it was today, else the date. */
export function formatWhen(ms: number, now = Date.now()): string {
  const date = new Date(ms);
  return date.toDateString() === new Date(now).toDateString()
    ? date.toLocaleTimeString(LOCALES[shown], { hour: '2-digit', minute: '2-digit' }) : date.toLocaleDateString(LOCALES[shown]);
}

/** For tests: the third forms, and every catalog. */
export const fewForms = (): Readonly<Partial<Record<Language, Few>>> => FEW;
export const catalogs = (): Readonly<Record<Language, Messages>> => CATALOGS;
