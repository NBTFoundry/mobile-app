// SPDX-License-Identifier: MPL-2.0
import { CODING_CHECKED, CODING_WRITES, codingView } from '../src/installer/coding';
import type { Coding } from '../modules/car-install';

const read = (fields: Partial<Coding>): Coding =>
  ({ known: true, coded: false, codable: false, restorable: false, ...fields });

describe('head-unit coding on the phone', () => {
  it('never offers Code for apps or Restore coding while coding writes are off', () => {
    expect(CODING_WRITES).toBe(false);
    // Whatever an installed core reports (cores before the gate still say codable and restorable).
    for (const coding of [read({ codable: true }), read({ codable: true, restorable: true }), read({ coded: true, restorable: true })]) {
      const view = codingView(coding);
      expect(view.code).toBe(false);
      expect(view.restore).toBe(false);
    }
  });

  it('tells an uncoded head unit how to code it with BimmerCode or E-Sys', () => {
    expect(codingView(read({ codable: true })).status).toBe('installer.codingManual');
    expect(codingView(read({})).status).toBe('installer.codingManual');
    expect(codingView(read({ coded: true })).status).toBe('installer.codingOn');
  });

  it('asks to check the coding of a head unit the installer coded before', () => {
    expect(codingView(read({})).changed).toBe(false);
    expect(codingView(read({ changed: true })).changed).toBe(true);
    // Cores before `changed` said so with `restorable` (the backup is there).
    expect(codingView(read({ coded: true, restorable: true })).changed).toBe(true);
  });

  it('offers Coding checked only when the installed core can remove the note', () => {
    expect(CODING_CHECKED).toBe('codingChecked');
    // A core with the tool says so with `dismissible`, while its backup is there.
    expect(codingView(read({ changed: true, dismissible: true })).dismiss).toBe(true);
    expect(codingView(read({ coded: true, changed: true, dismissible: true })).dismiss).toBe(true);
    // Older cores never send it: the note stays, without the button.
    const older = codingView(read({ changed: true }));
    expect(older.changed && !older.dismiss).toBe(true);
    expect(codingView(read({ coded: true, restorable: true })).dismiss).toBe(false);
    // No note, no button.
    expect(codingView(read({ dismissible: true })).dismiss).toBe(false);
    // Coding writes off or on, the same.
    expect(codingView(read({ changed: true, dismissible: true }), true).dismiss).toBe(true);
  });

  it('keeps the tools for when a car proves a write', () => {
    const on = codingView(read({ codable: true, restorable: true }), true);
    expect(on).toEqual({ status: 'installer.codingOff', code: true, restore: true, changed: true, dismiss: false });
    expect(codingView(read({ coded: true, restorable: true }), true).code).toBe(false);
  });
});
