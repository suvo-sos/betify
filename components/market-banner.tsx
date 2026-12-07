"use client";

import { useState } from "react";
import { MarketLogo } from "@/components/market-logo";

/**
 * The short 21/9 banner on top of a market card.
 *
 * Image priority: the market's own image_url when present (and
 * loadable), else the coin logo the app already renders
 * (components/market-logo.tsx — coin detected from the question,
 * chart-glyph fallback for non-coin markets). A broken image URL
 * falls back to the logo instead of showing a broken-image icon.
 */
export function MarketBanner({
  imageUrl,
  question,
}: {
  imageUrl: string | null | undefined;
  question: string;
}) {
  const [failed, setFailed] = useState(false);

  if (imageUrl && !failed) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={imageUrl}
        alt=""
        draggable={false}
        loading="lazy"
        onError={() => setFailed(true)}
        className="aspect-[21/9] w-full object-cover"
      />
    );
  }

  return (
    <div
      className="flex aspect-[21/9] w-full items-center justify-center bg-muted"
      aria-hidden
    >
      <MarketLogo question={question} size={48} />
    </div>
  );
}
