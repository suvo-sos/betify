"use client";

import { useMemo, useState } from "react";
import { ChartLineData01Icon } from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import { detectPriceMarket } from "@/lib/coin-price";

/**
 * Coin logo for a market card.
 *
 * Prediction markets on Betify are mostly "will <COIN> be above/below
 * $X" questions, so the asset can be read straight from the question
 * with the same detector the Resolver uses (`detectPriceMarket`). The
 * icon itself comes from the public cryptocurrency-icons set on jsDelivr
 * (SVG, no key, no bundle cost). Anything that is not a coin-price
 * market — or an icon that fails to load — falls back to a neutral
 * chart glyph so the row layout never shifts.
 *
 * `stretch` makes the logo fill the full height of its flex row with a
 * 1:1 aspect ratio (square), i.e. as wide as the card is tall.
 */
const ICON_CDN = "https://cdn.jsdelivr.net/npm/cryptocurrency-icons@0.18.1/svg/color";

export function MarketLogo({
  question,
  size = 38,
  stretch = false,
  className,
}: {
  /** Market name/question, e.g. "SOL > $65 pada 17:21 WIB". */
  question: string;
  size?: number;
  /** Fill the row height, square (width = height). */
  stretch?: boolean;
  className?: string;
}) {
  const symbol = useMemo(
    () => detectPriceMarket(question)?.symbol ?? null,
    [question],
  );
  const [failed, setFailed] = useState(false);

  const box = stretch
    ? "self-stretch aspect-square"
    : "shrink-0 rounded-full";

  if (symbol && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={`${ICON_CDN}/${symbol.toLowerCase()}.svg`}
        alt={symbol}
        draggable={false}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`${box} ${className ?? ""}`}
        style={stretch ? undefined : { width: size, height: size }}
      />
    );
  }

  return (
    <div
      className={`flex items-center justify-center bg-muted text-muted-foreground ${box} ${className ?? ""}`}
      style={stretch ? undefined : { width: size, height: size }}
      aria-hidden
    >
      <HugeIcon icon={ChartLineData01Icon} size={stretch ? 28 : Math.round(size * 0.5)} />
    </div>
  );
}
