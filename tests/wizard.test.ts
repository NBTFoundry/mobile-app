// SPDX-License-Identifier: MPL-2.0
import { initialState, reduce, started, working } from '../src/installer/state';
import { effectiveStep, previousStep } from '../src/installer/wizard';

describe('installer wizard', () => {
  it('follows manual steps while idle and locks into session states when active', () => {
    const idle = initialState();
    expect(effectiveStep('prepare', idle)).toBe('prepare');
    expect(effectiveStep('method', idle)).toBe('method');
    expect(effectiveStep('connect', idle)).toBe('connect');
    // Without a connected session, install/finish fall back to connect.
    expect(effectiveStep('install', idle)).toBe('connect');
    expect(effectiveStep('finish', idle)).toBe('connect');

    const connecting = started(idle);
    expect(effectiveStep('prepare', connecting)).toBe('connect');
    expect(effectiveStep('method', connecting)).toBe('connect');

    const asking = reduce(connecting, { type: 'confirmActivation', host: '169.254.199.119:22', hint: null }, 1);
    expect(effectiveStep('method', asking)).toBe('connect');

    const onlyConnected = reduce(connecting, { type: 'connected' }, 2);
    expect(effectiveStep('connect', onlyConnected)).toBe('connect');

    const ready = reduce(onlyConnected, { type: 'target', ok: true }, 3);
    expect(effectiveStep('connect', ready)).toBe('install');
    expect(effectiveStep('install', ready)).toBe('install');
    expect(effectiveStep('finish', ready)).toBe('finish');

    const installing = working(ready);
    expect(effectiveStep('connect', installing)).toBe('install');

    const restartPrompt = reduce(installing, { type: 'restartNeeded' }, 4);
    const installed = reduce(restartPrompt, { type: 'installFinished', ok: true }, 5);
    expect(effectiveStep('install', installed)).toBe('finish');

    const restarting = working(installed, true);
    expect(effectiveStep('install', restarting)).toBe('finish');

    const droppedOnReboot = reduce(restarting, { type: 'finished', text: 'closed' }, 6);
    expect(effectiveStep('prepare', droppedOnReboot)).toBe('finish');
  });

  it('keeps finish visible after install completes without restart, and falls back on ordinary disconnect', () => {
    const ready = reduce(reduce(started(initialState()), { type: 'connected' }, 1), { type: 'target', ok: true }, 2);
    const updated = reduce(working(ready), { type: 'updateFinished', ok: true }, 3);
    expect(updated.installedOk).toBe(true);
    expect(effectiveStep('install', updated)).toBe('finish');
    expect(effectiveStep('finish', updated)).toBe('finish');

    const closedAfterUpdate = reduce(updated, { type: 'finished', text: 'closed' }, 4);
    expect(effectiveStep('finish', closedAfterUpdate)).toBe('finish');

    const failedDrop = reduce(ready, { type: 'finished', text: 'lost' }, 5);
    expect(effectiveStep('install', failedDrop)).toBe('connect');
    expect(effectiveStep('finish', failedDrop)).toBe('connect');
  });

  it('moves hardware back only across safe wizard transitions', () => {
    const idle = initialState();
    expect(previousStep('prepare', idle)).toBeUndefined();
    expect(previousStep('method', idle)).toBe('prepare');
    expect(previousStep('connect', idle)).toBe('method');

    const running = started(idle);
    expect(previousStep('connect', running)).toBeUndefined();

    const ready = reduce(reduce(running, { type: 'connected' }, 1), { type: 'target', ok: true }, 2);
    expect(previousStep('install', ready)).toBeUndefined();
    expect(previousStep('finish', ready)).toBe('install');

    const withRestart = reduce(ready, { type: 'restartNeeded' }, 3);
    expect(previousStep('finish', withRestart)).toBeUndefined();
    expect(previousStep('install', working(ready))).toBeUndefined();
  });
});
