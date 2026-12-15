// SPDX-License-Identifier: MPL-2.0
/** Coding checked from the phone: shown by what the installed core says, run by the core. */
import { actionsFacade, activateActions } from '../modules/car-install/actions';
import type { ActionHost, Program } from '../modules/car-install/host';
import type { InstallerEvent } from '../modules/car-install';
import { CODING_CHECKED, codingView } from '../src/installer/coding';
import { initialState, reduce, started, type InstallerState } from '../src/installer/state';

const settings = { host: '192.168.1.119', port: 22, user: 'root', password: 'fixture', gateway: null };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** A connected session with a core whose `connected` reads a head unit the installer coded before. */
async function session(dismissible: boolean | undefined) {
  let nativeListener: (event: InstallerEvent) => void = () => {};
  const native = {
    addListener: (_: string, callback: typeof nativeListener) => { nativeListener = callback; return { remove() {} }; },
    releasePrepared: jest.fn(),
    connect: jest.fn().mockResolvedValue({ addresses: [], mobileData: false, cable: false }),
    execute: jest.fn(),
  } as unknown as ActionHost;
  const tools: (string | null)[][] = [];
  const coding = (changed: boolean) => ({ type: 'coding' as const, known: true, coded: true, codable: false, restorable: false,
    changed, ...(dismissible === undefined ? {} : { dismissible: dismissible && changed }) });
  const program: Program = {
    host: 1,
    create(_host, emit) {
      return {
        connected: async () => { emit(coding(true)); },
        install: async () => {}, update: async () => {},
        tool: async (name, text) => {
          tools.push([name, text]);
          if (name === 'codingChecked' && dismissible) emit(coding(false));
          emit({ type: 'toolFinished', ok: dismissible === true, text: 'Completed.' });
        },
      };
    },
  };
  const facade = actionsFacade(native);
  activateActions(program, dismissible === undefined ? '0.10.0' : '0.11.0');
  let state: InstallerState = started(initialState());
  facade.addListener('onEvent', event => { state = reduce(state, event, 0); });
  await facade.connect(settings);
  nativeListener({ type: 'connected' });
  nativeListener({ type: 'target', ok: true });
  await tick();
  return { facade, tools, state: () => state };
}

test('a core with Coding checked shows the button, and pressing it runs the core’s tool', async () => {
  const s = await session(true);
  expect(codingView(s.state().coding!)).toMatchObject({ changed: true, dismiss: true });
  expect(s.facade.tool(CODING_CHECKED, null)).toBe(true);
  await tick();
  expect(s.tools).toEqual([['codingChecked', null]]);
  // The core read the coding again: the note and its button are gone.
  expect(codingView(s.state().coding!)).toMatchObject({ changed: false, dismiss: false });
  expect(s.state().lastOutcome).toEqual({ kind: 'tool', ok: true });
});

test('an older core keeps the note without the button', async () => {
  const s = await session(undefined);
  expect(codingView(s.state().coding!)).toMatchObject({ changed: true, dismiss: false });
});
