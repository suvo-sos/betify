export type HapticStyle = "light" | "medium" | "heavy" | "selection";

const PATTERNS: Record<HapticStyle, number | number[]> = {
  light: 10,
  medium: 20,
  heavy: 30,
  selection: 8,
};

export function haptic(style: HapticStyle = "light") {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  try {
    navigator.vibrate(PATTERNS[style]);
  } catch {
    // ignore unsupported/blocked vibration
  }
}
