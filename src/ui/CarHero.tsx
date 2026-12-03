// SPDX-License-Identifier: MPL-2.0
/** The phone and the car's wide ID6 display, and the link between them: dots pulse while joining
 * the car's Wi-Fi and stay lit when connected; the display's three tiles wave while HTTP requests run. */
import { Fragment, useEffect, useState } from 'react';
import { Animated, Easing } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { useReducedMotion, type LinkState } from './motion';
import { useColors } from './theme';

const AnimatedCircle = Animated.createAnimatedComponent(Circle);
const AnimatedRect = Animated.createAnimatedComponent(Rect);
const DOTS = [70, 83, 96, 109];
const TILES = [143, 185, 227];
const REDUCED_BODY = [0.32, 0.2, 0.1];
const REDUCED_HEAD = [1, 0.65, 0.35];
const SCREEN_BEZEL =
  'M 137 17 L 269 17 Q 274 17 275 22 L 282 70 Q 283 75 278 75 L 128 75 Q 123 75 124 70 L 131 22 Q 132 17 137 17 Z';

export function CarHero({ state, requesting = false, height = 56 }: { state: LinkState; requesting?: boolean; height?: number }) {
  const colors = useColors();
  const still = useReducedMotion();
  const [wifiPhase] = useState(() => new Animated.Value(0));
  const [httpPhase] = useState(() => new Animated.Value(0));
  const wifiBusy = state === 'busy' && !still;
  const httpBusy = requesting && !still;

  useEffect(() => {
    if (!wifiBusy) {
      wifiPhase.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.timing(wifiPhase, {
      toValue: 1, duration: 1400, easing: Easing.linear, useNativeDriver: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [wifiBusy, wifiPhase]);

  useEffect(() => {
    if (!httpBusy) {
      httpPhase.setValue(0);
      return;
    }
    const loop = Animated.loop(Animated.timing(httpPhase, {
      toValue: 1, duration: 1200, easing: Easing.linear, useNativeDriver: false,
    }));
    loop.start();
    return () => loop.stop();
  }, [httpBusy, httpPhase]);

  const dotOpacity = state === 'on' ? 1 : state === 'busy' ? 0.6 : 0.25;
  return (
    <Svg width="100%" height={height} viewBox="0 14 300 64" fill="none" strokeLinecap="round" strokeLinejoin="round"
      accessibilityElementsHidden importantForAccessibility="no">
      <Rect x={20} y={18} width={32} height={56} rx={6} stroke={colors.muted} strokeWidth={2} />
      <Path d="M32 67h8" stroke={colors.muted} strokeWidth={2} />
      {DOTS.map((cx, i) => {
        const start = 0.05 + i * 0.18;
        return wifiBusy
          ? <AnimatedCircle key={cx} cx={cx} cy={46} r={2.8} fill={colors.accent}
            opacity={wifiPhase.interpolate({
              inputRange: [0, start, start + 0.1, start + 0.38, 1],
              outputRange: [0.2, 0.2, 1, 0.2, 0.2],
            })} />
          : <Circle key={cx} cx={cx} cy={46} r={2.8} fill={state === 'off' ? colors.muted : colors.accent}
            opacity={dotOpacity} />;
      })}
      <Path d={SCREEN_BEZEL} fill={colors.page} stroke={colors.text} strokeWidth={2} />
      <Rect x={143} y={22.5} width={8} height={2.5} rx={1} fill={colors.muted} opacity={0.45} />
      <Rect x={249} y={22.5} width={14} height={2.5} rx={1} fill={colors.muted} opacity={0.45} />
      <Path d="M269 45l3 3.5-3 3.5" stroke={colors.glow} strokeWidth={1.8} opacity={state === 'off' ? 0.35 : 0.85} />
      {TILES.map((x, i) => {
        const start = 0.04 + i * 0.24;
        const inputRange = [0, start, start + 0.14, start + 0.44, 1];
        return (
          <Fragment key={x}>
            <Rect x={x} y={29} width={36} height={38} rx={2.5} fill={colors.line} />
            <Rect x={x} y={29} width={36} height={8} rx={2} fill={colors.muted} opacity={0.22} />
            {httpBusy ? (
              <>
                <AnimatedRect x={x} y={29} width={36} height={38} rx={2.5} fill={colors.fill}
                  opacity={httpPhase.interpolate({ inputRange, outputRange: [0.06, 0.06, 0.36, 0.06, 0.06] })} />
                <AnimatedRect x={x} y={29} width={36} height={8} rx={2} fill={colors.fill}
                  opacity={httpPhase.interpolate({ inputRange, outputRange: [0.15, 0.15, 1, 0.15, 0.15] })} />
              </>
            ) : requesting ? (
              <>
                <Rect x={x} y={29} width={36} height={38} rx={2.5} fill={colors.fill} opacity={REDUCED_BODY[i]} />
                <Rect x={x} y={29} width={36} height={8} rx={2} fill={colors.fill} opacity={REDUCED_HEAD[i]} />
              </>
            ) : i === 0 ? (
              <>
                <Rect x={x} y={29} width={36} height={38} rx={2.5} fill={colors.fill} opacity={state === 'off' ? 0.14 : 0.3} />
                <Rect x={x} y={29} width={36} height={8} rx={2} fill={colors.fill} opacity={state === 'off' ? 0.45 : 1} />
              </>
            ) : null}
          </Fragment>
        );
      })}
    </Svg>
  );
}
