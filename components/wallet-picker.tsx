"use client";

import { useEffect, useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Wallet picker — a shadcn Dialog window with one Card per wallet
 * (Phantom and Solflare). It detects the wallets in this browser
 * (readyState) and shows that right in the window: installed wallets
 * are listed first with a green "Installed in this browser" badge.
 * Tapping an installed wallet connects it; tapping one that isn't
 * installed opens its website so the user can install it.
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

  const sorted = useMemo(() => {
    return [...wallets].sort((a, b) => {
      const aInstalled = a.readyState === WalletReadyState.Installed ? 0 : 1;
      const bInstalled = b.readyState === WalletReadyState.Installed ? 0 : 1;
      return aInstalled - bInstalled;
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

  function handlePick(name: string, installed: boolean, url: string) {
    setError(null);
    if (!installed) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    setPendingConnect(name);
    select(name as never);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Connect a wallet</DialogTitle>
          <DialogDescription>
            Wallets in this browser are shown below — installed ones are
            listed first and marked, so you can see what this browser has.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2.5">
          {sorted.map((w) => {
            const installed = w.readyState === WalletReadyState.Installed;
            const busy = connecting && wallet?.adapter.name === w.adapter.name;
            return (
              <Card
                key={w.adapter.name}
                className="cursor-pointer py-0 transition hover:border-primary hover:shadow-md"
                onClick={() =>
                  handlePick(w.adapter.name, installed, w.adapter.url)
                }
              >
                <CardContent className="flex items-center gap-3 px-4 py-3.5">
                  <img
                    src={w.adapter.icon}
                    alt={`${w.adapter.name} icon`}
                    className="h-9 w-9 shrink-0 rounded-lg"
                  />
                  <span className="min-w-0 flex-1 truncate text-base font-semibold">
                    {w.adapter.name}
                  </span>
                  {busy ? (
                    <Badge variant="secondary">Connecting…</Badge>
                  ) : installed ? (
                    <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
                      Installed in this browser
                    </Badge>
                  ) : (
                    <Badge variant="outline">Not in this browser — Get</Badge>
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
