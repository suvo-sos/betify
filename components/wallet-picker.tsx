"use client";

import { useMemo, useState } from "react";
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
  const { wallets, select, connect } = useWallet();
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sorted = useMemo(() => {
    return [...wallets].sort((a, b) => {
      const aInstalled = a.readyState === WalletReadyState.Installed ? 0 : 1;
      const bInstalled = b.readyState === WalletReadyState.Installed ? 0 : 1;
      return aInstalled - bInstalled;
    });
  }, [wallets]);

  async function handlePick(name: string, installed: boolean, url: string) {
    setError(null);
    if (!installed) {
      window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    setConnecting(name);
    try {
      select(name as never);
      await connect();
      onOpenChange(false);
      onConnected();
    } catch {
      setError(`Could not connect to ${name}. Make sure the wallet is unlocked and try again.`);
    } finally {
      setConnecting(null);
    }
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
          {sorted.map((wallet) => {
            const installed = wallet.readyState === WalletReadyState.Installed;
            const busy = connecting === wallet.adapter.name;
            return (
              <Card
                key={wallet.adapter.name}
                className="cursor-pointer py-0 transition hover:border-primary hover:shadow-md"
                onClick={() =>
                  handlePick(wallet.adapter.name, installed, wallet.adapter.url)
                }
              >
                <CardContent className="flex items-center gap-3 px-4 py-3.5">
                  <img
                    src={wallet.adapter.icon}
                    alt={`${wallet.adapter.name} icon`}
                    className="h-9 w-9 shrink-0 rounded-lg"
                  />
                  <span className="min-w-0 flex-1 truncate text-base font-semibold">
                    {wallet.adapter.name}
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
