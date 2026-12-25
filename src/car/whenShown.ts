// SPDX-License-Identifier: MPL-2.0
/** A screen's repeated reads of the car. JavaScript's timers also run in the background while the
 * Home Assistant forward goes on there (haBackground.ts): a screen nobody sees must not read the
 * car then, nor join its Wi-Fi. */
import { AppState } from 'react-native';

/** Calls `run` after `ms`, or once the app is back in front if it is not by then. The function
 * returned cancels it. */
export function laterWhenShown(run: () => void, ms: number): () => void {
  let waiting: { remove: () => void } | undefined;
  const timer = setTimeout(() => {
    if (AppState.currentState !== 'background') { run(); return; }
    waiting = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      waiting?.remove();
      run();
    });
  }, ms);
  return () => { clearTimeout(timer); waiting?.remove(); };
}
