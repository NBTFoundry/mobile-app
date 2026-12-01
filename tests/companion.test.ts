// SPDX-License-Identifier: MPL-2.0
import { isValue, parseCompanion, ROWS_MAX, searchUrl, windowValue, WIDGETS_MAX } from '../src/protocol/companion';

describe('phone page', () => {
  it('reads every widget', () => {
    expect(parseCompanion('COMPANION\toff\n')).toEqual({ on: false });
    const page = 'COMPANION\tready\n7\ntitle\tBoost\ntext\t1.2 bar\nbutton\tgo\tGo\ntoggle\tlog\tLog\t1\n'
      + 'choice\tmode\tMode\tsport\teco,sport\nprogress\tOil\t75\n';
    expect(parseCompanion(page)).toEqual({ on: true, sequence: '7', widgets: [
      { kind: 'title', text: 'Boost' }, { kind: 'text', text: '1.2 bar' },
      { kind: 'button', id: 'go', label: 'Go' }, { kind: 'toggle', id: 'log', label: 'Log', on: true },
      { kind: 'choice', id: 'mode', label: 'Mode', value: 'sport', choices: ['eco', 'sport'] },
      { kind: 'progress', label: 'Oil', percent: 75 },
    ] });
  });

  it('leaves out a malformed widget, not the page', () => {
    const bad = ['title', 'title\t', 'title\ta\tb', 'button\tGo\tGo', 'button\tgo', 'toggle\tlog\tLog\t2',
      'choice\tmode\tMode\trace\teco,sport', 'choice\tm\tM\ta\ta,a', 'choice\tm\tM\ta\t' + Array(13).fill('a').map((a, i) => a + i).join(','),
      'progress\tOil\t101', 'progress\tOil\t07', 'slider\tx\tX', 'text\t' + 'é'.repeat(61), 'text\ta\u0001',
      'button\tgo\tGo', 'button\tgo\tAgain'];
    const page = parseCompanion(`COMPANION\tready\n1\n${bad.join('\n')}\n`);
    expect(page).toEqual({ on: true, sequence: '1', widgets: [{ kind: 'button', id: 'go', label: 'Go' }] });
    expect(parseCompanion('COMPANION\tready\n1\ntext\t' + 'é'.repeat(60) + '\n')).toMatchObject({ widgets: [{ kind: 'text' }] });
  });

  it.each([
    'COMPANION\tready\n', 'COMPANION\tready\nx\ntext\ta\n', 'COMPANION\tready\n01\n', 'COMPANION\ton\n',
    'COMPANION\tready\n1\ntext\ta', `COMPANION\tready\n1\n${'text\ta\n'.repeat(WIDGETS_MAX + 1)}`,
  ])('rejects a malformed reply %#', text => expect(() => parseCompanion(text)).toThrow());

  it('reads a list and its window (bridge 1.11)', () => {
    const page = parseCompanion('COMPANION\tready\n3\nlist\tgames\tGames\t40\t20\t20\tAlpha\t21\tBeta\n');
    expect(page).toEqual({ on: true, sequence: '3', widgets: [{ kind: 'list', id: 'games', label: 'Games', total: 40,
      first: 20, next: 22, rows: [{ key: '20', text: 'Alpha' }, { key: '21', text: 'Beta' }] }] });
    // An empty list; a malformed row is left out, its place kept for paging.
    expect(parseCompanion('COMPANION\tready\n1\nlist\tg\tG\t0\t0\n')).toMatchObject({ widgets: [{ total: 0, rows: [] }] });
    expect(parseCompanion('COMPANION\tready\n1\nlist\tg\tG\t9\t0\t@1\tx\tk\ty\tk\tz\n'))
      .toMatchObject({ widgets: [{ next: 3, rows: [{ key: 'k', text: 'y' }] }] });
    expect(windowValue(40)).toBe('@40');
    expect(isValue(windowValue(4294967295))).toBe(true);
  });

  it('leaves out a malformed list', () => {
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `${i}\tRow ${i}`).join('\t');
    const bad = ['list\tg\tG\t2\t1\t0\ta\t1\tb', 'list\tG\tG\t1\t0\t0\ta', 'list\tg\tG\t01\t0',
      'list\tg\tG\t1\t0\t0', 'list\tg\t\t1\t0\t0\ta', `list\tg\tG\t99\t0\t${rows(ROWS_MAX + 1)}`,
      'list\tg\tG\t4294967296\t0'];
    const page = parseCompanion(`COMPANION\tready\n1\n${bad.join('\n')}\ntext\tok\n`);
    expect(page).toEqual({ on: true, sequence: '1', widgets: [{ kind: 'text', text: 'ok' }] });
    expect(parseCompanion(`COMPANION\tready\n1\nlist\tg\tG\t99\t0\t${rows(ROWS_MAX)}\n`))
      .toMatchObject({ widgets: [{ next: ROWS_MAX }] });
  });

  it('reads a search and builds its address', () => {
    const page = parseCompanion('COMPANION\tready\n2\nsearch\tSearch the web\tBMW DME 2E8B & P0171?\n'
      + 'search\tS\nsearch\tS\ta\tb\nsearch\t\tq\n');
    expect(page).toEqual({ on: true, sequence: '2', widgets: [
      { kind: 'search', label: 'Search the web', query: 'BMW DME 2E8B & P0171?' }] });
    expect(searchUrl('BMW DME 2E8B & P0171?')).toBe('https://www.google.com/search?q=BMW%20DME%202E8B%20%26%20P0171%3F');
  });

  it('checks event values', () => {
    expect(isValue('', true) && isValue('eco') && !isValue('') && !isValue('a,b') && !isValue('a\tb')
      && !isValue('x'.repeat(25))).toBe(true);
  });
});
