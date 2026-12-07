"use client";

import { useEffect, useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import {
  ArrowRight01Icon,
  Download01Icon,
  Loading03Icon,
  Radar01Icon,
  Wallet01Icon,
} from "@hugeicons/core-free-icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { HugeIcon } from "@/components/huge-icon";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Wallet picker — a clean shadcn Dialog with one row per wallet
 * (Phantom, Solflare, WalletConnect). Big wallet icon + name only;
 * a detected wallet shows a radar icon (not a green tick — a tick
 * reads as "already connected") plus an explicit Connect button;
 * arrow = tap to connect, download = not installed, spinner =
 * connecting. No long text.
 *
 * readyState matters: "Installed" = browser extension, tap to connect.
 * "Loadable" = connectable but not an extension — WalletConnect lives
 * here: tap to connect and its modal opens (QR on desktop, deep link
 * to the wallet app on a phone). Only "NotDetected"/"Unsupported"
 * opens the wallet's website to install it.
 *
 * Connect flow: select() only picks the wallet — the actual connect()
 * runs in the effect below, after the selected wallet has landed in
 * state. Calling connect() in the same tick as select() would read the
 * old (unselected) wallet and fail with "wallet not selected".
 */
export function WalletPicker({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected: () => void;
}) {
  const { wallets, select, connect, wallet } = useWallet();
  const [pendingConnect, setPendingConnect] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Connectable = extension installed, or loadable (WalletConnect).
  // Only NotDetected / Unsupported fall through to "get the wallet".
  function isConnectable(w: (typeof wallets)[number]) {
    return (
      w.readyState === WalletReadyState.Installed ||
      w.readyState === WalletReadyState.Loadable
    );
  }

  const sorted = useMemo(() => {
    return [...wallets].sort((a, b) => {
      const rank = (w: (typeof wallets)[number]) =>
        w.readyState === WalletReadyState.Installed
          ? 0
          : w.readyState === WalletReadyState.Loadable
            ? 1
            : 2;
      return rank(a) - rank(b);
    });
  }, [wallets]);

  // Runs connect() only once the picked wallet is the selected one.
  useEffect(() => {
    if (!pendingConnect || !wallet || wallet.adapter.name !== pendingConnect) return;
    setPendingConnect(null);
    setConnecting(true);
    setError(null);
    connect()
      .then(() => {
        onOpenChange(false);
        onConnected();
      })
      .catch(() => {
        setError(
          `Could not connect to ${pendingConnect}. Make sure the wallet is unlocked and try again.`
        );
      })
      .finally(() => setConnecting(false));
  }, [pendingConnect, wallet, connect, onConnected, onOpenChange]);

  function handlePick(name: string, connectable: boolean, url: string) {
    setError(null);
    if (!connectable) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    setPendingConnect(name);
    select(name as never);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="rounded-3xl p-7 sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HugeIcon icon={Wallet01Icon} size={22} />
            Connect a wallet
          </DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {sorted.map((w) => {
            const installed = w.readyState === WalletReadyState.Installed;
            const connectable = isConnectable(w);
            const busy = connecting && wallet?.adapter.name === w.adapter.name;
            return (
              <Card
                key={w.adapter.name}
                className="cursor-pointer py-0 transition hover:bg-accent"
                onClick={() =>
                  handlePick(w.adapter.name, connectable, w.adapter.url)
                }
              >
                <CardContent className="flex items-center gap-4 px-4 py-3.5">
                  <img
                    src={w.adapter.icon}
                    alt={`${w.adapter.name} icon`}
                    className="h-11 w-11 shrink-0 rounded-xl"
                  />
                  <span className="min-w-0 flex-1 truncate text-base font-semibold">
                    {w.adapter.name}
                  </span>
                  {busy ? (
                    <HugeIcon
                      icon={Loading03Icon}
                      size={20}
                      className="shrink-0 animate-spin text-muted-foreground"
                    />
                  ) : (
                    <>
                      {installed ? (
                        <HugeIcon
                          icon={Radar01Icon}
                          size={22}
                          className="shrink-0 text-muted-foreground"
                        />
                      ) : connectable ? (
                        <HugeIcon
                          icon={ArrowRight01Icon}
                          size={20}
                          className="shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <HugeIcon
                          icon={Download01Icon}
                          size={20}
                          className="shrink-0 text-muted-foreground"
                        />
                      )}
                      {connectable && (
                        <Button
                          type="button"
                          size="sm"
                          className="shrink-0"
                          onClick={(e) => {
                            e.stopPropagation();
                            handlePick(
                              w.adapter.name,
                              connectable,
                              w.adapter.url
                            );
                          }}
                        >
                          Connect
                        </Button>
                      )}
                    </>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
