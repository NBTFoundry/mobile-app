// SPDX-License-Identifier: MPL-2.0
import { installPackage, installRun, NoPackage, StoppedFollowing } from '../src/protocol/actions';
import { CarError, LinkError, type CarSession } from '../src/protocol/session';

/** A car that answers each route from a script; what it was asked, in order. */
function car(script: Record<string, (string | CarError | LinkError)[]>) {
  const asked: string[] = [];
  const session = {
    ok: async (route: string, body?: { kind: string; text?: unknown }) => {
      asked.push(body?.kind === 'text' && typeof body.text === 'string' ? `${route} ${body.text.trim()}` : route);
      const next = script[route]?.shift();
      if (next === undefined) throw new Error(`unexpected ${route}`);
      if (next instanceof Error) throw next;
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
  it('announces the run to a manager before batches, sends each package once the one before ended and goes on after a failure', async () => {
    const { session, asked } = car({
      '/v1/companion/event': [new CarError(400, 'bad-request'), 'OK\n'],
      '/v1/upload': ['STATUS\twaiting\tChecking the package\n', new CarError(409, 'busy'),
        'STATUS\twaiting\tChecking the package\n', 'STATUS\twaiting\tChecking the package\n'],
      '/v1/status': ['STATUS\tverified\tReview and confirm on the car\n', 'STATUS\tinstalled\tUpdate installed\n',
        'STATUS\tfailed\tprevious application restored\n', 'STATUS\tinstalling\tInstalling update\n',
        'STATUS\tinstalled\tUpdate installed\n'],
    });
    const { seen, hooks: h } = hooks();
    const outcomes = await installRun(session, [file(1), file(2), file(3)], h, follow);
    expect(outcomes.map(s => s.state)).toEqual(['installed', 'failed', 'installed']);
    expect(asked[0]).toBe('/v1/companion/event manager\tupdate-batch\t3');
    expect(asked[1]).toBe('/v1/companion/event manager\tupdate-all\t3');
    expect(asked.filter(a => a === '/v1/upload')).toHaveLength(4);
    expect(seen.filter(s => s.startsWith('start'))).toEqual(['start 0', 'start 1', 'start 1', 'start 2']);
  });

  it('sends the whole batch, then follows the one review and the installs', async () => {
    const { session, asked } = car({
      '/v1/companion/event': ['OK\n'],
      '/v1/upload': ['STATUS\tstaged\tPackage checked\n', new CarError(400, 'bad-request'),
        'STATUS\twaiting\tChecking the package\n'],
      '/v1/status': ['STATUS\tstaged\tPackage rejected: not installed\n',
        'STATUS\tverified\tPackage verified; approve in iDrive\n',
        'STATUS\tverified\tPackage verified; approve in iDrive\n',
        'STATUS\tinstalling\tgauges (1 of 2)\n', 'STATUS\tinstalling\tpcsx (2 of 2)\n',
        'STATUS\tfailed\tNot installed: pcsx\n'],
    });
    const { seen, hooks: h } = hooks();
    const batch: string[] = [];
    const files = [{ ...file(1), app: 'gauges' }, { ...file(2), app: 'doom' }, { ...file(3), app: 'pcsx' }];
    const outcomes = await installRun(session, files, { ...h, onBatch: s => batch.push(s.state) }, follow);
    expect(asked[0]).toBe('/v1/companion/event manager\tupdate-batch\t3');
    expect(asked.filter(a => a === '/v1/upload')).toHaveLength(3);
    expect(outcomes.map(s => s.state)).toEqual(['installed', 'failed', 'failed']);
    expect(seen.filter(s => s.startsWith('start'))).toEqual(['start 0', 'start 1', 'start 2']);
    expect(batch).toEqual(['verified', 'installing', 'installing', 'failed']);
  });

  it('goes on with the batch past a lost answer, and gives up when the car is gone', async () => {
    const script = (lost: number) => car({
      '/v1/companion/event': ['OK\n'],
      '/v1/upload': ['STATUS\twaiting\tChecking the package\n', new CarError(400, 'bad-request')],
      '/v1/status': [...Array<LinkError>(lost).fill(new LinkError('timeout')), 'STATUS\tstaged\tPackage checked\n',
        new LinkError('timeout'), 'STATUS\tverified\tPackage verified; approve in iDrive\n',
        'STATUS\tinstalled\tUpdates installed\n'],
    });
    const files = [{ ...file(1), app: 'gauges' }, { ...file(2), app: 'doom' }];
    const outcomes = await installRun(script(2).session, files, hooks().hooks, follow);
    expect(outcomes.map(s => s.state)).toEqual(['installed', 'failed']);
    await expect(installRun(script(3).session, files, hooks().hooks, follow)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('announces the batch again without a package it cannot download in its patch\'s place', async () => {
    const { session, asked } = car({
      '/v1/companion/event': ['OK\n', 'OK\n'],
      '/v1/upload': ['STATUS\tstaged\tPackage checked\n', new CarError(400, 'bad-request'),
        'STATUS\tstaged\tPackage checked\n', 'STATUS\tverified\tPackage verified; approve in iDrive\n'],
      '/v1/status': ['STATUS\tfull\tThis update needs the full file\n',
        'STATUS\tfailed\tNot installed: pcsx\n'],
    });
    const { seen, hooks: h } = hooks();
    const files = [{ ...file(1), app: 'gauges' },
      { ...file(2), app: 'doom', full: async () => { throw new NoPackage(new Error('offline')); } }, { ...file(3), app: 'pcsx' }];
    const outcomes = await installRun(session, files, h, follow);
    expect(asked.filter(a => a.startsWith('/v1/companion'))).toEqual([
      '/v1/companion/event manager\tupdate-batch\t3', '/v1/companion/event manager\tupdate-batch\t2']);
    expect(asked.filter(a => a === '/v1/upload')).toHaveLength(4);
    expect(seen.filter(s => s.startsWith('start'))).toEqual(['start 0', 'start 1', 'start 0', 'start 2']);
    expect(outcomes.map(s => s.state)).toEqual(['installed', 'failed', 'failed']);
  });

  it('sends a package that did download, not its patch, in a batch announced again', async () => {
    const { session, asked } = car({
      '/v1/companion/event': ['OK\n', 'OK\n'],
      '/v1/upload': [new CarError(400, 'bad-request'), 'STATUS\tstaged\tPackage checked\n', new CarError(400, 'bad-request'),
        'STATUS\tverified\tPackage verified; approve in iDrive\n'],
      '/v1/status': ['STATUS\tfull\tx\n', 'STATUS\tfull\tx\n', 'STATUS\tinstalled\tUpdates installed\n'],
    });
    let downloads = 0;
    const files = [{ ...file(1), app: 'gauges', full: async () => { downloads += 1; return file(4); } },
      { ...file(2), app: 'doom', full: async () => { throw new NoPackage(new Error('offline')); } }];
    const outcomes = await installRun(session, files, hooks().hooks, follow);
    expect(downloads).toBe(1);
    expect(asked.filter(a => a === '/v1/upload')).toHaveLength(4);
    expect(outcomes.map(s => s.state)).toEqual(['installed', 'failed']);
  });

  it('sends nothing more when no package is left, and stops for the user', async () => {
    const script = () => car({ '/v1/companion/event': ['OK\n'], '/v1/upload': [new CarError(400, 'bad-request')],
      '/v1/status': ['STATUS\tfull\tx\n'] });
    const one = (error: Error) => [{ ...file(1), full: async () => { throw error; } }];
    const none = await installRun(script().session, one(new NoPackage(new Error('offline'))), hooks().hooks, follow);
    expect(none.map(s => s.state)).toEqual(['failed']);
    await expect(installRun(script().session, one(new StoppedFollowing()), hooks().hooks, follow)).rejects.toBeInstanceOf(StoppedFollowing);
  });

  it('ends the batch when the driver cancels its review', async () => {
    const { session } = car({
      '/v1/companion/event': ['OK\n'],
      '/v1/upload': ['STATUS\tstaged\tPackage checked\n', 'STATUS\tverified\tPackage verified; approve in iDrive\n'],
      '/v1/status': ['STATUS\tcancelled\tSession closed\n'],
    });
    const outcomes = await installRun(session, [file(1), file(2)], hooks().hooks, follow);
    expect(outcomes.map(s => s.state)).toEqual(['cancelled', 'cancelled']);
  });

  it('stops when the driver leaves a review, and sends its updates to an older manager all the same', async () => {
    const { session, asked } = car({
      '/v1/companion/event': [new CarError(400, 'bad-request'), new CarError(400, 'bad-request')],
      '/v1/upload': ['STATUS\twaiting\tChecking the package\n'],
      '/v1/status': ['STATUS\tcancelled\tSession closed\n'],
    });
    const outcomes = await installRun(session, [file(1), file(2)], hooks().hooks, follow);
    expect(outcomes.map(s => s.state)).toEqual(['cancelled']);
    expect(asked.filter(a => a === '/v1/upload')).toHaveLength(1);
  });

  it('sends the package in the place of a patch the car cannot use, within the batch', async () => {
    const { session, asked } = car({
      '/v1/companion/event': ['OK\n'],
      '/v1/upload': ['STATUS\twaiting\tChecking the package\n', 'STATUS\tstaged\tPackage checked\n',
        new CarError(400, 'bad-request'), 'STATUS\tverified\tPackage verified; approve in iDrive\n'],
      '/v1/status': ['STATUS\tfull\tSend the full package\n', 'STATUS\tfull\tSend the full package\n',
        'STATUS\tinstalled\tUpdates installed\n'],
    });
    const full = [jest.fn(async () => file(8)), jest.fn(async () => file(9))];
    const outcomes = await installRun(session, [{ ...file(1), app: 'gauges', full: full[0] }, { ...file(2), app: 'doom', full: full[1] }],
      hooks().hooks, follow);
    expect(outcomes.map(s => s.state)).toEqual(['installed', 'installed']);
    expect(full.map(f => f.mock.calls.length)).toEqual([1, 1]);
    expect(asked.filter(a => a === '/v1/upload')).toHaveLength(4);
  });

  it('sends the package once for a refused patch, and says so when there is none to send', async () => {
    const answers = () => ({ '/v1/upload': ['STATUS\twaiting\tChecking the package\n', 'STATUS\twaiting\tChecking the package\n'],
      '/v1/status': ['STATUS\tfull\tSend the full package\n', 'STATUS\tinstalled\tUpdate installed\n'] });
    const send = jest.fn(async () => file(9));
    expect((await installPackage(car(answers()).session, { ...file(1), full: send }, () => undefined, { ...follow, onStatus: () => undefined })).state)
      .toBe('installed');
    expect(send).toHaveBeenCalledTimes(1);
    expect((await installPackage(car(answers()).session, file(1), () => undefined, { ...follow, onStatus: () => undefined })).state).toBe('full');
  });

  it('announces nothing for one package', async () => {
    const { session, asked } = car({ '/v1/upload': ['STATUS\twaiting\tChecking the package\n'],
      '/v1/status': ['STATUS\tinstalled\tUpdate installed\n'] });
    await installRun(session, [file(1)], hooks().hooks, follow);
    expect(asked).toEqual(['/v1/upload', '/v1/status']);
  });
});
