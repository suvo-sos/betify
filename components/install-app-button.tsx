"use client";

import { useState } from "react";
import { Download01Icon } from "@hugeicons/core-free-icons";
import { HugeIcon } from "./huge-icon";
import { Button } from "./ui/button";
import { usePwaInstall } from "@/lib/use-pwa-install";

const SITE_URL = "https://stock.suvo-uio.workers.dev/";

/**
 * Install button that always shows (when the app is not already installed)
 * and works in any browser: it shows the native install prompt when the
 * browser offers one, and otherwise shows the manual steps for that
 * browser. `variant="row"` is the drawer row, `variant="button"` is the
 * Settings page button.
 */
export function InstallAppButton({ variant }: { variant: "row" | "button" }) {
  const { canInstall, installed, isIos, isAndroid, isInAppBrowser, promptInstall } = usePwaInstall();
  const [showSteps, setShowSteps] = useState(false);
  const [copied, setCopied] = useState(false);

  if (installed) {
    return variant === "row" ? (
      <p className="px-2.5 py-2 text-xs text-muted-foreground">Installed on this device.</p>
    ) : (
      <p className="mt-1 text-sm text-muted-foreground">Installed on this device.</p>
    );
  }

  const onClick = async () => {
    if (canInstall) {
      const outcome = await promptInstall();
      // The prompt failed or was unavailable after all: fall back to steps.
      if (outcome === null) setShowSteps((v) => !v);
      return;
    }
    setShowSteps((v) => !v);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(SITE_URL);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const steps = isInAppBrowser ? (
    <div className="space-y-2">
      <p>This in-app browser can&apos;t install apps.</p>
      <p>Open the link below in Chrome on your phone, then tap Install app there.</p>
      <button
        type="button"
        onClick={() => void copyLink()}
        className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-secondary"
      >
        {copied ? "Link copied" : "Copy app link"}
      </button>
    </div>
  ) : isIos ? (
    <p>Tap Share, then Add to Home Screen.</p>
  ) : isAndroid ? (
    <p>Tap your browser&apos;s menu (⋮), then &ldquo;Install app&rdquo; or &ldquo;Add to Home screen&rdquo;.</p>
  ) : (
    <p>Use your browser&apos;s menu, or the install icon in the address bar, and choose Install app.</p>
  );

  if (variant === "row") {
    return (
      <div>
        <Button type="button" variant="ghost" className="h-[3.25rem] w-full justify-start gap-3 px-3 text-[1.1375rem]" onClick={() => void onClick()}>
          <HugeIcon icon={Download01Icon} size={21} />
          Install app
        </Button>
        {showSteps && <div className="px-3 pb-2 text-xs text-muted-foreground">{steps}</div>}
      </div>
    );
  }

  return (
    <div>
      <Button type="button" onClick={() => void onClick()} className="mt-3">
        <HugeIcon icon={Download01Icon} size={16} />
        Install app
      </Button>
      {showSteps && <div className="mt-3 text-sm text-muted-foreground">{steps}</div>}
    </div>
  );
}
