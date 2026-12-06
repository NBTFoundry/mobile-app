// SPDX-License-Identifier: MPL-2.0
/** Left-edge swipe-back container for pushed iOS screens. */
import { useEffect, useState, type ReactNode } from 'react';
import { Animated, Easing, PanResponder, type ViewStyle } from 'react-native';
import { edgeSwipeOffset, shouldCaptureEdgeSwipe, shouldCommitEdgeSwipe } from './edgeSwipe';
import { useReducedMotion } from './motion';

type Props = {
  enabled: boolean;
  onBack: () => void;
  style?: ViewStyle;
  children: ReactNode;
};

function createEdgeSwipe(dragX: Animated.Value, initial: { enabled: boolean; onBack: () => void; still: boolean }) {
  let enabled = initial.enabled;
  let onBack = initial.onBack;
  let still = initial.still;
  let start: { x: number; y: number } | null = null;

  const reset = () => {
    start = null;
    if (still) {
      dragX.setValue(0);
      return;
    }
    Animated.timing(dragX, {
      toValue: 0,
      duration: 150,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  };

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponderCapture: event => {
      start = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
      return false;
    },
    onMoveShouldSetPanResponderCapture: (event, gestureState) => {
      if (!start) return false;
      const dx = event.nativeEvent.pageX - start.x;
      const dy = event.nativeEvent.pageY - start.y;
      return shouldCaptureEdgeSwipe(enabled, start.x, dx, dy, gestureState.numberActiveTouches || 1);
    },
    onPanResponderMove: event => {
      if (!start) return;
      dragX.setValue(edgeSwipeOffset(event.nativeEvent.pageX - start.x, still));
    },
    onPanResponderRelease: (event, gestureState) => {
      const dx = start ? event.nativeEvent.pageX - start.x : 0;
      start = null;
      if (shouldCommitEdgeSwipe(dx, gestureState.vx)) {
        dragX.setValue(0);
        onBack();
        return;
      }
      reset();
    },
    onPanResponderTerminate: reset,
  });

  return {
    panHandlers: panResponder.panHandlers,
    sync(next: { enabled: boolean; onBack: () => void; still: boolean }) {
      const disabled = enabled && !next.enabled;
      enabled = next.enabled;
      onBack = next.onBack;
      still = next.still;
      if (disabled) {
        start = null;
        dragX.setValue(0);
      }
    },
  };
}

/** Captures single-finger left-edge horizontal drags and calls `onBack` on commit. */
export function EdgeSwipeBack({ enabled, onBack, style, children }: Props) {
  const still = useReducedMotion();
  const [dragX] = useState(() => new Animated.Value(0));
  const [swipe] = useState(() => createEdgeSwipe(dragX, { enabled, onBack, still }));

  useEffect(() => {
    swipe.sync({ enabled, onBack, still });
  }, [swipe, enabled, onBack, still]);

  return (
    <Animated.View style={[style, { transform: [{ translateX: dragX }] }]} {...swipe.panHandlers}>
      {children}
    </Animated.View>
  );
}
