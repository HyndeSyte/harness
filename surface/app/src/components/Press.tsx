import type { ReactNode } from "react";
import { Platform, Pressable, type HostInstance, type AccessibilityRole, type StyleProp, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withSpring } from "react-native-reanimated";
import { tap } from "../haptics";
import { useKeyboardMode } from "../keyboardMode";
import { RADII, TAP, useTheme } from "../theme";

// Every control: at least 44 points tall, a spring that settles at 98% while pressed (none when he has
// asked for less motion), a light haptic, a role and a label for screen readers, and a visible focus ring
// on web for the keyboard.
export function Press({
  onPress,
  label,
  hint,
  role = "button",
  style,
  containerStyle,
  children,
  testID,
  disabled,
  expanded,
  selected,
  current,
  haptic = true,
  dim = true,
  pressRef,
}: {
  onPress: () => void;
  label?: string;
  hint?: string;
  role?: AccessibilityRole;
  style?: StyleProp<ViewStyle>;
  containerStyle?: StyleProp<ViewStyle>;
  children: ReactNode;
  testID?: string;
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  current?: boolean; // the page he is on, in a list of pages
  haptic?: boolean;
  // false: a disabled control keeps its full colour (one that is only busy, and still read).
  dim?: boolean;
  pressRef?: React.Ref<HostInstance>;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const keyboard = useKeyboardMode();
  const scale = useSharedValue(1);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const spring = { damping: 18, stiffness: 420, mass: 0.6 };
  return (
    <Pressable
      ref={pressRef}
      testID={testID}
      onPress={() => {
        if (haptic) tap();
        onPress();
      }}
      onPressIn={() => {
        if (!reduced) scale.value = withSpring(0.98, spring);
      }}
      onPressOut={() => {
        scale.value = reduced ? 1 : withSpring(1, spring);
      }}
      disabled={disabled}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={hint}
      aria-expanded={expanded}
      aria-selected={selected}
      aria-current={current ? "page" : undefined}
      accessibilityState={disabled ? { disabled: true } : undefined}
      style={(state) => [
        { minHeight: TAP, borderRadius: RADII.row },
        containerStyle,
        Platform.OS === "web" && keyboard && (state as { focused?: boolean }).focused
          ? ({ outlineColor: theme.ink, outlineStyle: "solid", outlineWidth: 2, outlineOffset: 2 } as ViewStyle)
          : null,
      ]}
    >
      <Animated.View style={[{ minHeight: TAP }, style, anim, disabled && dim ? { opacity: 0.5 } : null]}>{children}</Animated.View>
    </Pressable>
  );
}
