// SPDX-License-Identifier: MPL-2.0
import { reachManagerUsb, type OpeningEvent } from '../src/protocol/opening';
import { CarSession, LinkError, type Link, type LinkRequest, type LinkResponse } from '../src/protocol/session';
import { SoftwareKey } from './support/softwareKey';

const TARGET = `usb:${'0123456789abcdef'.repeat(2)}:worker`;

/** The cable's stream: each wake is answered by the next of `wakes` (the last one stays). */
class Cable implements Link {
  routes: string[] = [];
  constructor(public wakes: ([number, string] | LinkError)[]) {}
  async request(r: LinkRequest): Promise<LinkResponse> {
    this.routes.push(r.route);
    if (r.route === '/v1/nonce') return { status: 200, nonce: 'ab'.repeat(32), body: 'NBT-REQ-USB-1\n' };
    const next = this.wakes.length > 1 ? this.wakes.shift()! : this.wakes[0]!;
    if (next instanceof LinkError) throw next;
    return { status: next[0], nonce: 'cd'.repeat(32), body: next[1] };
  }
}

const WORKER: [number, string] = [404, 'ERR route\n'];
const run = (cable: Cable, byHandMs?: number) => {
  const events: OpeningEvent[] = [];
  let reopened = 0;
  const session = new CarSession(cable, new SoftwareKey(), TARGET);
  return reachManagerUsb(session, async () => { reopened++; }, e => events.push(e), { cancelled: false },
    async () => undefined, byHandMs).then(() => ({ events, reopened }));
};

describe('reaching App Manager over the cable', () => {
  it('is there at once when its worker has the cable', async () => {
    const cable = new Cable([WORKER]);
    expect(await run(cable)).toEqual({ events: [], reopened: 0 });
    expect(cable.routes).toEqual(['/v1/nonce', '/v1/wake']);
  });

  it('asks the door to open it, and follows the cable changing hands', async () => {
    const cable = new Cable([[202, 'WAKE\topening\n'], [200, 'WAKE\topening\n'], new LinkError('usb-lost'), WORKER]);
    const { events, reopened } = await run(cable);
    expect(events.map(e => e.kind)).toEqual(['waking', 'opening']);
    expect(reopened).toBe(3);
  });

  it('leaves it to the driver when the car does not open it', async () => {
    const cable = new Cable([[200, 'WAKE\tmoving\n'], [200, 'WAKE\tmoving\n'], WORKER]);
    expect((await run(cable)).events).toEqual([{ kind: 'waking' }, { kind: 'by-hand', reason: 'moving' }]);
    await expect(run(new Cable([[200, 'WAKE\toff\n']]), 0)).rejects.toThrow('manager-closed');
  });

  it('only probes on a build that cannot ask over the cable', async () => {
    const cable = new Cable([new LinkError('not-allowed')]);
    expect(await run(cable)).toEqual({ events: [], reopened: 0 });
    expect(cable.routes).toEqual(['/v1/nonce', '/v1/wake', '/v1/nonce']);
  });
});
