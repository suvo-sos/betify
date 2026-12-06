"use client";

import { useEffect } from "react";
import { haptic } from "@/lib/haptics";

const INTERACTIVE_SELECTOR =
  "button, a[href], [role='button'], [role='tab'], [role='menuitem'], [role='option'], input, select, textarea, summary, [data-haptic]";

export function HapticsListener() {
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target instanceof Element ? e.target.closest(INTERACTIVE_SELECTOR) : null;
      if (!target) return;
      if (target instanceof HTMLButtonElement || target instanceof HTMLInputElement) {
        if (target.disabled) return;
      }
      if (target.getAttribute("aria-disabled") === "true") return;
      haptic("light");
    };

    document.addEventListener("pointerdown", onPointerDown, { passive: true });
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, []);

  return null;
}
