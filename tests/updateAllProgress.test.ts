// SPDX-License-Identifier: MPL-2.0
import { betweenPackages, installShare, sentShare } from '../src/car/updateAllProgress';

describe('Update all progress', () => {
  it('counts the bytes of every package on one bar', () => {
    const sizes = [100, 300, 600];
    expect(sentShare(sizes, 0, 0)).toBe(0);
    expect(sentShare(sizes, 0, 100)).toBe(0.1);
    expect(sentShare(sizes, 1, 150)).toBe(0.25);
    expect(sentShare(sizes, 2, 600)).toBe(1);
    expect(sentShare(sizes, 2, 9999)).toBe(1);
    expect(sentShare([0, 0], 1, 0)).toBe(0);
  });

  it('keeps sending between packages, not after the last', () => {
    expect(betweenPackages({ state: 'waiting', message: 'Checking the package' }, 0, 3)).toBe(true);
    expect(betweenPackages({ state: 'staged', message: 'Package checked' }, 1, 3)).toBe(true);
    expect(betweenPackages({ state: 'failed', message: 'Package rejected' }, 1, 3)).toBe(true);
    expect(betweenPackages({ state: 'waiting', message: 'Checking the package' }, 2, 3)).toBe(false);
    expect(betweenPackages({ state: 'verified', message: 'Review and confirm on the car' }, 0, 3)).toBe(false);
  });

  it('follows the car installing them', () => {
    expect(installShare({ state: 'installing', message: 'gauges (1 of 4)' })).toBe(0);
    expect(installShare({ state: 'installing', message: 'doom (3 of 4)' })).toBe(0.5);
    expect(installShare({ state: 'installing', message: 'Installing update' })).toBeUndefined();
    expect(installShare({ state: 'verified', message: 'doom (3 of 4)' })).toBeUndefined();
  });
});
