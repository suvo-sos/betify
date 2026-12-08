"use client";

import { useState } from "react";
import { MarketLogo } from "@/components/market-logo";

/**
 * The market's image on the left of a row.
 *
 * Image priority: the market's own image_url when present (and
 * loadable), else the coin logo the app already renders
 * (components/market-logo.tsx — coin detected from the question,
 * chart-glyph fallback for non-coin markets). A broken image URL falls
 * back to the logo instead of a broken-image icon.
 *
 * `panel` is the default: a cover image filling the left 20% of the
 * card at full height, so the question and prices own the other 80%.
 * `square` is the small 56px tile, for lists without room for a panel.
 */
export function MarketThumb({
  imageUrl,
  question,
  variant = "panel",
  className = "",
}: {
  imageUrl: string | null | undefined;
  question: string;
  variant?: "panel" | "square";
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(imageUrl) && !failed;

  if (variant === "panel") {
    // The wrapper is what stretches to the row height (an <img> keeps
    // its own aspect ratio in a flex row), and the image fills it.
    return (
      <div
        className={`relative min-h-32 w-[20%] min-w-0 shrink-0 self-stretch overflow-hidden bg-muted ${className}`}
      >
        {showImage ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={imageUrl as string}
            alt=""
            draggable={false}
            loading="lazy"
            onError={() => setFailed(true)}
            className="absolute inset-0 size-full object-cover"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center" aria-hidden>
            <MarketLogo question={question} size={40} />
          </div>
        )}
      </div>
    );
  }

  const box = "size-14 shrink-0 overflow-hidden rounded-xl bg-muted";

  if (showImage) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={imageUrl as string}
        alt=""
        draggable={false}
        loading="lazy"
        onError={() => setFailed(true)}
        className={`${box} object-cover ${className}`}
      />
    );
  }

  return (
    <div
      className={`flex items-center justify-center ${box} ${className}`}
      aria-hidden
    >
      <MarketLogo question={question} size={30} />
    </div>
  );
}
