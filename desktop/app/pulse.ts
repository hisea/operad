// The one pulse of nsh 0.10 (desktop/app/.nsh/types/nsh/index.d.ts: `Animated.keyframes`,
// `KeyframeTiming.iterations` and `reduceMotion`): a native opacity keyframe loop, not a
// timer that renders the view. When the system asks for less motion, nothing runs.
import { Animated, createAnimatedValue, effect, reduceMotion, type AnimatedValue } from "nsh";

const PULSE_MS = 1600;

/** Opacity for a view that pulses 1 -> 0.4 -> 1 every 1.6 s while `active` and motion is allowed. */
export function pulseOpacity(active: () => boolean): AnimatedValue {
  const opacity = createAnimatedValue(1);
  effect(() => {
    if (!active() || reduceMotion()) return undefined;
    const animation = Animated.keyframes(opacity, {
      keyframes: [1, 0.4, 1],
      duration: PULSE_MS,
      easing: "easeInOut",
      iterations: "infinite",
    });
    void animation.start();
    return () => animation.reset();
  });
  return opacity;
}
