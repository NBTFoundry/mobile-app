// SPDX-License-Identifier: MPL-2.0
/** An application's phone page (the manager's docs/companion-bridge.md): `COMPANION\toff\n`,
 * or `COMPANION\tready\n`, a sequence line and one widget per line. The page comes from the
 * application: a malformed widget is left out, not the page; a malformed row, not the list. */
import { ProtocolError, isU64 } from './bytes';
import { MAX_REPLY } from './replies';

export type Widget =
  | { kind: 'title'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'button'; id: string; label: string }
  | { kind: 'toggle'; id: string; label: string; on: boolean }
  | { kind: 'choice'; id: string; label: string; value: string; choices: string[] }
  | { kind: 'progress'; label: string; percent: number }
  /** A button that opens a web search for `query` in the browser; nothing goes to the car. */
  | { kind: 'search'; label: string; query: string }
  /** Rows `first` to `next - 1` of `total` (bridge 1.11); `rows` leaves out malformed ones. */
  | { kind: 'list'; id: string; label: string; total: number; first: number; next: number; rows: ListRow[] };

export type ListRow = { key: string; text: string };

export type CompanionPage = { on: false } | { on: true; sequence: string; widgets: Widget[] };

export const WIDGETS_MAX = 32;
export const ROWS_MAX = 50;
const ID = /^[a-z0-9_-]{1,24}$/;
const CONTROL = /[\x00-\x1f\x7f]/;

/** UTF-8 bytes of `text`. */
function utf8Length(text: string): number {
  let n = 0;
  for (const c of text) {
    const code = c.codePointAt(0)!;
    n += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return n;
}

const isText = (s: string | undefined): s is string =>
  !!s && !CONTROL.test(s) && utf8Length(s) <= 120;
/** A choice, or an event's value: up to 24 bytes, no comma (`empty`: may be empty). */
export const isValue = (s: string | undefined, empty = false): s is string =>
  s !== undefined && (empty || s.length > 0) && !CONTROL.test(s) && !s.includes(',') && utf8Length(s) <= 24;
export const isWidgetId = (s: string | undefined): s is string => !!s && ID.test(s);
/** A list's count or row number: canonical decimal, 32 bits. */
const isCount = (s: string | undefined): s is string => !!s && /^(0|[1-9][0-9]{0,9})$/.test(s) && Number(s) <= 0xffffffff;

/** Where a search widget sends the browser. */
export const searchUrl = (query: string) => `https://www.google.com/search?q=${encodeURIComponent(query)}`;

/** The event value that asks list for its rows from `first`. */
export const windowValue = (first: number) => `@${first}`;

function list(fields: string[]): Widget | undefined {
  const [id, label, total, first, ...cells] = fields;
  if (!isWidgetId(id) || !isText(label) || !isCount(total) || !isCount(first) || cells.length % 2) return undefined;
  const count = cells.length / 2;
  if (count > ROWS_MAX || Number(first) + count > Number(total)) return undefined;
  const rows: ListRow[] = [];
  const keys = new Set<string>();
  for (let i = 0; i < cells.length; i += 2) {
    const key = cells[i], text = cells[i + 1];
    if (isValue(key) && !key.startsWith('@') && isText(text) && !keys.has(key)) {
      keys.add(key);
      rows.push({ key, text });
    }
  }
  return { kind: 'list', id, label, total: Number(total), first: Number(first), next: Number(first) + count, rows };
}

function widget(line: string): Widget | undefined {
  const fields = line.split('\t');
  if (fields[0] === 'list') return list(fields.slice(1));
  const [kind, a, b, c, d, ...rest] = fields;
  if (rest.length) return undefined;
  switch (kind) {
    case 'title':
    case 'text':
      return isText(a) && b === undefined ? { kind, text: a } : undefined;
    case 'button':
      return isWidgetId(a) && isText(b) && c === undefined ? { kind, id: a, label: b } : undefined;
    case 'toggle':
      return isWidgetId(a) && isText(b) && (c === '0' || c === '1') && d === undefined
        ? { kind, id: a, label: b, on: c === '1' } : undefined;
    case 'choice': {
      const choices = d?.split(',') ?? [];
      return isWidgetId(a) && isText(b) && isValue(c) && choices.length <= 12 && choices.includes(c)
        && choices.every(v => isValue(v)) && new Set(choices).size === choices.length
        ? { kind, id: a, label: b, value: c, choices } : undefined;
    }
    case 'progress':
      return isText(a) && c === undefined && b !== undefined && /^(0|[1-9][0-9]?|100)$/.test(b)
        ? { kind, label: a, percent: Number(b) } : undefined;
    case 'search':
      return isText(a) && isText(b) && c === undefined ? { kind, label: a, query: b } : undefined;
    default:
      return undefined;
  }
}

export function parseCompanion(text: string): CompanionPage {
  if (text === 'COMPANION\toff\n') return { on: false };
  if (text.length > MAX_REPLY || !text.startsWith('COMPANION\tready\n') || !text.endsWith('\n')) {
    throw new ProtocolError('bad-reply');
  }
  const [sequence, ...lines] = text.slice(16, -1).split('\n');
  if (!sequence || !isU64(sequence, true) || lines.length > WIDGETS_MAX) throw new ProtocolError('bad-reply');
  const ids = new Set<string>();
  const widgets: Widget[] = [];
  for (const line of lines) {
    const w = widget(line);
    if (!w) continue;
    if ('id' in w) {
      if (ids.has(w.id)) continue;
      ids.add(w.id);
    }
    widgets.push(w);
  }
  return { on: true, sequence, widgets };
}
