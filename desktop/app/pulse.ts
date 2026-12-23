// The one pulse of nsh 0.11 (desktop/app/.nsh/types/nsh/index.d.ts: `Animated.keyframes` and `KeyframeTiming.iterations`):
// a native opacity keyframe loop, not a timer that renders the view. Its numbers, and whether it runs with the system's
// reduced motion (it stands still), are the rules of motion (../src/logic/motion.ts, through ./motion).
import { Animated, createAnimatedValue, effect, type AnimatedValue } from "nsh";
import { rules } from "./motion";

/** Opacity for a view that pulses while `active` and the rules let it move. */
export function pulseOpacity(active: () => boolean): AnimatedValue {
  const opacity = createAnimatedValue(1);
  effect(() => {
    const rule = rules().pulse;
    if (!active() || rule === undefined) return undefined;
    const animation = Animated.keyframes(opacity, {
      keyframes: rule.keyframes,
      duration: rule.ms,
      easing: rule.easing,
      iterations: "infinite",
    });
    void animation.start();
    return () => animation.reset();
  });
  return opacity;
}
