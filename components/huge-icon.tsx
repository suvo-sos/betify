"use client";

import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react";
import type { ComponentPropsWithoutRef } from "react";

type Props = {
  icon: IconSvgElement;
  size?: number;
  className?: string;
} & Omit<ComponentPropsWithoutRef<typeof HugeiconsIcon>, "icon" | "size" | "className">;

export function HugeIcon({ icon, size = 18, className, ...rest }: Props) {
  return <HugeiconsIcon icon={icon} size={size} className={className} {...rest} />;
}
