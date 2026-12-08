// SPDX-License-Identifier: MPL-2.0
import { pictureOf } from '../src/screens/activityPicture';

describe('pictureOf', () => {
  it('shows the cable while joining by USB, Wi-Fi otherwise', () => {
    expect(pictureOf({ phase: 'running' })).toBe('connect');
    expect(pictureOf({ phase: 'running' }, true)).toBe('cable');
    expect(pictureOf({ phase: 'running', stage: 'connect' }, true)).toBe('cable');
    expect(pictureOf({ phase: 'running', stage: 'transfer' }, true)).toBe('transfer');
    expect(pictureOf({ phase: 'done' }, true)).toBe('done');
    expect(pictureOf({ phase: 'failed' }, true)).toBe('failed');
  });
});
