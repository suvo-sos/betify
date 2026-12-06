"use client";

import { useEffect, useState } from "react";

// True on phones and tablets: a narrow viewport or a coarse (touch) pointer.
// The app treats tablets like phones: single-column card placement,
// icon-only header tabs, narrower cards.
export function useTouchLayout(): boolean {
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1023px), (pointer: coarse)");
    const update = () => setTouch(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return touch;
}
