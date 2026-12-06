"use client";

import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { ComponentPropsWithoutRef } from "react";

type Props = {
  icon: IconSvgElement;
  size?: number;
  className?: string;
} & Omit<ComponentPropsWithoutRef<typeof HugeiconsIcon>, "icon" | "size" | "className">;

export function HugeIcon({ icon, size = 18, className, ...rest }: Props) {
  // 1.3× to match the global +30% UI scale (root font-size in globals.css);
  // SVG width/height are px numbers, so they don't follow rem growth.
  return <HugeiconsIcon icon={icon} size={Math.round(size * 1.3)} className={className} {...rest} />;
}
