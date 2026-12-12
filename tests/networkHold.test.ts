// SPDX-License-Identifier: MPL-2.0
import { BACKGROUND_RELEASE_MS, IDLE_RELEASE_MS, releaseAfterInstall, releaseDelay } from '../src/car/networkHold';

describe('releaseDelay', () => {
  it('keeps the car network for the idle delay in the foreground', () => {
    expect(releaseDelay(0, 1_000_000)).toBe(IDLE_RELEASE_MS);
  });

  it('keeps it two minutes after going to the background', () => {
    expect(BACKGROUND_RELEASE_MS).toBe(2 * 60_000);
    expect(releaseDelay(1_000_000, 1_000_000)).toBe(BACKGROUND_RELEASE_MS);
    expect(releaseDelay(1_000_000, 1_000_000 + 90_000)).toBe(30_000);
  });

  it('lets go at once once the two minutes have passed', () => {
    expect(releaseDelay(1_000_000, 1_000_000 + BACKGROUND_RELEASE_MS)).toBe(0);
    expect(releaseDelay(1_000_000, 1_000_000 + 10 * 60_000)).toBe(0);
  });
});

describe('releaseAfterInstall', () => {
  it('releases on Android Wi-Fi when android-auto was installed or updated', () => {
    expect(releaseAfterInstall('android', 'wifi', undefined, ['android-auto'], [])).toBe(true);
    expect(releaseAfterInstall('android', undefined, undefined, ['gauges', 'android-auto'], undefined)).toBe(true);
  });

  it('releases on Android Wi-Fi when another app was installed while android-auto is running', () => {
    expect(releaseAfterInstall('android', 'wifi', undefined, ['gauges'], [{ id: 'android-auto', running: true }])).toBe(true);
  });

  it('keeps holding when android-auto is stopped or absent and another app was installed', () => {
    expect(releaseAfterInstall('android', 'wifi', undefined, ['gauges'], [{ id: 'android-auto', running: false }])).toBe(false);
    expect(releaseAfterInstall('android', 'wifi', undefined, ['gauges'], [{ id: 'gauges', running: true }])).toBe(false);
    expect(releaseAfterInstall('android', 'wifi', undefined, [], [{ id: 'android-auto', running: true }])).toBe(true);
  });

  it('never triggers on USB, desk cars, or iOS', () => {
    expect(releaseAfterInstall('android', 'usb', undefined, ['android-auto'], [{ id: 'android-auto', running: true }])).toBe(false);
    expect(releaseAfterInstall('android', 'wifi', '192.168.1.10', ['android-auto'], undefined)).toBe(false);
    expect(releaseAfterInstall('ios', 'wifi', undefined, ['android-auto'], [{ id: 'android-auto', running: true }])).toBe(false);
  });
});
