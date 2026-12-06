// SPDX-License-Identifier: MPL-2.0
import { installRun } from '../src/protocol/actions';
import { CarError, type CarSession } from '../src/protocol/session';

/** A car that answers each route from a script; what it was asked, in order. */
function car(script: Record<string, (string | CarError)[]>) {
  const asked: string[] = [];
  const session = {
    ok: async (route: string, body?: { kind: string; text?: unknown }) => {
      asked.push(body?.kind === 'text' && typeof body.text === 'string' ? `${route} ${body.text.trim()}` : route);
      const next = script[route]?.shift();
      if (next === undefined) throw new Error(`unexpected ${route}`);
      if (next instanceof CarError) throw next;
      return { status: route === '/v1/upload' ? 202 : 200, body: next };
    },
  } as unknown as CarSession;
  return { session, asked };
}

const file = (n: number) => ({ uri: `file:///p${n}`, size: 1, sha256: String(n).repeat(64) });
const hooks = () => {
  const seen: string[] = [];
  return { seen, hooks: { onStart: (i: number) => seen.push(`start ${i}`), onProgress: () => undefined,
    onStatus: (i: number, s: { state: string }) => seen.push(`${i} ${s.state}`) } };
};
const follow = { cancel: { cancelled: false }, wait: async () => undefined };

describe('Update all', () => {
  it('announces the run, sends each package once the one before ended and goes on after a failure', async () => {
    const { session, asked } = car({
      '/v1/companion/event': ['OK\n'],
      '/v1/upload': ['STATUS\twaiting\tChecking the package\n', new CarError(409, 'busy'),
        'STATUS\twaiting\tChecking the package\n', 'STATUS\twaiting\tChecking the package\n'],
      '/v1/status': ['STATUS\tverified\tReview and confirm on the car\n', 'STATUS\tinstalled\tUpdate installed\n',
        'STATUS\tfailed\tprevious application restored\n', 'STATUS\tinstalling\tInstalling update\n',
        'STATUS\tinstalled\tUpdate installed\n'],
    });
    const { seen, hooks: h } = hooks();
    const outcomes = await installRun(session, [file(1), file(2), file(3)], h, follow);
    expect(outcomes.map(s => s.state)).toEqual(['installed', 'failed', 'installed']);
    expect(asked[0]).toBe('/v1/companion/event manager\tupdate-all\t3');
    expect(asked.filter(a => a === '/v1/upload')).toHaveLength(4);
    expect(seen.filter(s => s.startsWith('start'))).toEqual(['start 0', 'start 1', 'start 1', 'start 2']);
  });

  it('stops when the driver leaves a review, and sends its updates to an older manager all the same', async () => {
    const { session, asked } = car({
      '/v1/companion/event': [new CarError(400, 'bad-request')],
      '/v1/upload': ['STATUS\twaiting\tChecking the package\n'],
      '/v1/status': ['STATUS\tcancelled\tSession closed\n'],
    });
    const outcomes = await installRun(session, [file(1), file(2)], hooks().hooks, follow);
    expect(outcomes.map(s => s.state)).toEqual(['cancelled']);
    expect(asked.filter(a => a === '/v1/upload')).toHaveLength(1);
  });

  it('announces nothing for one package', async () => {
    const { session, asked } = car({ '/v1/upload': ['STATUS\twaiting\tChecking the package\n'],
      '/v1/status': ['STATUS\tinstalled\tUpdate installed\n'] });
    await installRun(session, [file(1)], hooks().hooks, follow);
    expect(asked).toEqual(['/v1/upload', '/v1/status']);
  });
});
