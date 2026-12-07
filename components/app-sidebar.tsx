"use client";

import {
  AiChat02Icon,
  ArtificialIntelligence01Icon,
  Logout01Icon,
  News01Icon,
  Settings01Icon,
  Target01Icon,
  Wallet01Icon,
} from "@hugeicons/core-free-icons";
import type { PublicKey } from "@solana/web3.js";
import { Space_Grotesk } from "next/font/google";
import { HugeIcon } from "@/components/huge-icon";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";

export type HomeView =
  | "predictions"
  | "belief"
  | "positions"
  | "news"
  | "ai"
  | "settings";

const spaceGrotesk = Space_Grotesk({ subsets: ["latin"], weight: ["700"] });

const VIEWS: Array<{
  id: HomeView;
  label: string;
  icon: typeof Target01Icon;
}> = [
  { id: "predictions", label: "Predictions", icon: Target01Icon },
  { id: "belief", label: "Belief", icon: ArtificialIntelligence01Icon },
  { id: "positions", label: "Positions", icon: Wallet01Icon },
  { id: "news", label: "News", icon: News01Icon },
];

export function AppSidebar({
  view,
  onViewChange,
  connected,
  publicKey,
  walletIcon,
  walletName,
  paperTotalUsd,
  onConnect,
  onDisconnect,
}: {
  view: HomeView;
  onViewChange: (view: HomeView) => void;
  connected: boolean;
  publicKey: PublicKey | null;
  walletIcon?: string;
  walletName?: string;
  paperTotalUsd: number;
  onConnect: () => void;
  onDisconnect: () => void;
}) {
  const fmtUsdShort = (n: number) =>
    `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
  const address = publicKey?.toBase58() ?? "";

  // Mobile renders the sidebar inside a Sheet: close it after any action
  // so the tapped view is visible straight away.
  const { isMobile, setOpenMobile } = useSidebar();
  const act = (fn: () => void) => () => {
    fn();
    if (isMobile) setOpenMobile(false);
  };

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <div className="flex h-9 items-center gap-2 overflow-hidden px-1 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
          <img
            src="/betify-mark-blue.svg"
            alt=""
            className="size-7 shrink-0"
          />
          <span className="truncate text-lg font-bold tracking-tight group-data-[collapsible=icon]:hidden">
            <span className={spaceGrotesk.className}>Betify</span>
          </span>
        </div>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Workspace</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {VIEWS.map((item) => (
                <SidebarMenuItem key={item.id}>
                  <SidebarMenuButton
                    isActive={view === item.id}
                    tooltip={item.label}
                    onClick={act(() => onViewChange(item.id))}
                  >
                    <HugeIcon icon={item.icon} size={18} />
                    <span>{item.label}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup>
          <SidebarGroupLabel>Tools</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={view === "ai"}
                  tooltip="Betify Predict God"
                  onClick={act(() => onViewChange("ai"))}
                >
                  <HugeIcon icon={AiChat02Icon} size={18} />
                  <span>Betify Predict God</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={view === "settings"}
                  tooltip="Settings"
                  onClick={act(() => onViewChange("settings"))}
                >
                  <HugeIcon icon={Settings01Icon} size={18} />
                  <span>Settings</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        <SidebarMenu>
          {!connected ? (
            <SidebarMenuItem>
              <SidebarMenuButton
                variant="outline"
                tooltip={`Paper Account ${fmtUsdShort(paperTotalUsd)}`}
                onClick={act(() => onViewChange("positions"))}
              >
                <HugeIcon icon={Wallet01Icon} size={18} />
                <span className="flex-1 group-data-[collapsible=icon]:hidden">
                  Paper Account
                </span>
                <span className="text-sidebar-foreground/70 text-xs tabular-nums group-data-[collapsible=icon]:hidden">
                  {fmtUsdShort(paperTotalUsd)}
                </span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ) : null}

          <SidebarMenuItem>
            {connected && publicKey ? (
              <>
                <SidebarMenuButton
                  size="lg"
                  tooltip={`${walletName ?? "Wallet"} · ${address.slice(0, 4)}…${address.slice(-4)}`}
                >
                  {walletIcon ? (
                    <img
                      src={walletIcon}
                      alt={`${walletName ?? "Wallet"} icon`}
                      className="size-8 shrink-0 rounded-lg"
                    />
                  ) : (
                    <HugeIcon icon={Wallet01Icon} size={18} />
                  )}
                  <span className="grid flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
                    <span className="truncate text-sm font-semibold">
                      {walletName ?? "Wallet"}
                    </span>
                    <span className="text-sidebar-foreground/70 truncate font-mono text-xs">
                      {address.slice(0, 4)}…{address.slice(-4)}
                    </span>
                  </span>
                </SidebarMenuButton>
                <SidebarMenuAction
                  showOnHover
                  aria-label="Disconnect wallet"
                  title="Disconnect wallet"
                  onClick={act(onDisconnect)}
                >
                  <HugeIcon icon={Logout01Icon} size={16} />
                </SidebarMenuAction>
              </>
            ) : (
              <Button
                type="button"
                className="w-full group-data-[collapsible=icon]:size-8 group-data-[collapsible=icon]:p-0"
                onClick={act(onConnect)}
              >
                <HugeIcon icon={Wallet01Icon} size={18} />
                <span className="group-data-[collapsible=icon]:hidden">
                  Connect Wallet
                </span>
              </Button>
            )}
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  );
}
