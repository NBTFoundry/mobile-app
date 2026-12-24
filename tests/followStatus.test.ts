// SPDX-License-Identifier: MPL-2.0
/** Following an action on the car: a poll or two lost on the way does not end it. */
import { followStatus } from '../src/protocol/actions';
import { CarError, LinkError, type CarSession } from '../src/protocol/session';

const answers = (...list: (string | Error)[]) => ({
  ok: async () => {
    const next = list.shift();
    if (next === undefined) throw new Error('asked too often');
    if (next instanceof Error) throw next;
    return { status: 200, body: next };
  },
}) as unknown as CarSession;
const follow = () => ({ onStatus: jest.fn(), cancel: { cancelled: false }, wait: async () => undefined });
const lost = () => new LinkError('timeout');
const INSTALLING = 'STATUS\tinstalling\tStarting\n';
const INSTALLED = 'STATUS\tinstalled\tInstalled\n';

it('goes on after two lost polls in a row, each time', async () => {
  const car = answers(lost(), lost(), INSTALLING, lost(), lost(), INSTALLED);
  expect((await followStatus(car, follow(), 60_000)).state).toBe('installed');
});

it('gives up at the third, at a refusal and when stopped', async () => {
  await expect(followStatus(answers(lost(), lost(), lost()), follow(), 60_000)).rejects.toThrow('timeout');
  await expect(followStatus(answers(new CarError(403, 'forbidden')), follow(), 60_000)).rejects.toThrow('403');
  await expect(followStatus(answers(new LinkError('stopped')), follow(), 60_000)).rejects.toThrow('stopped');
});
