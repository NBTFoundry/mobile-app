// SPDX-License-Identifier: MPL-2.0
import { AppState, type AppStateStatus } from 'react-native';
import { checkPlayUpdate } from '../modules/play-update';
import { followPlayUpdates, playAnswer, PLAY_RECHECK_MS } from '../src/store/playUpdate';

jest.mock('react-native', () => ({ AppState: { currentState: 'active', addEventListener: jest.fn() },
  Platform: { OS: 'android' } }));
jest.mock('../modules/play-update', () => ({ checkPlayUpdate: jest.fn() }));
jest.mock('../src/store/appUpdate', () => ({ runningRuntime: () => '0.9.0-5d44e665ebc6' }));

it('rechecks when Android comes back while the Play check is throttled', async () => {
  jest.useFakeTimers();
  const remove = jest.fn();
  let stateChanged: (state: AppStateStatus) => void = () => undefined;
  jest.mocked(AppState.addEventListener).mockImplementation((_, listener) => {
    stateChanged = listener;
    return { remove };
  });
  jest.mocked(checkPlayUpdate).mockResolvedValueOnce({ state: 'none', build: 0 })
    .mockResolvedValue({ state: 'available', build: 1028 });
  const stop = followPlayUpdates();
  try {
    expect(checkPlayUpdate).toHaveBeenCalledTimes(1);
    stateChanged('background');
    await jest.advanceTimersByTimeAsync(10_000);
    stateChanged('active');
    expect(checkPlayUpdate).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(PLAY_RECHECK_MS - 10_000);
    expect(checkPlayUpdate).toHaveBeenCalledTimes(2);
    expect(playAnswer()).toEqual({ state: 'available', build: 1028 });
    stateChanged('active');
    stateChanged('background');
    await jest.advanceTimersByTimeAsync(PLAY_RECHECK_MS);
    expect(checkPlayUpdate).toHaveBeenCalledTimes(2);
    stateChanged('active');
    expect(checkPlayUpdate).toHaveBeenCalledTimes(3);
    stateChanged('active');
    stop();
    await jest.advanceTimersByTimeAsync(PLAY_RECHECK_MS);
    expect(checkPlayUpdate).toHaveBeenCalledTimes(3);
    expect(remove).toHaveBeenCalled();
  } finally {
    stop();
    jest.useRealTimers();
  }
});
