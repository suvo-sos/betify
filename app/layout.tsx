import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import { ThemeProvider } from "@/components/theme-provider";
import { RegisterSw } from "@/components/register-sw";
import { ErrorToastProvider } from "@/components/error-toasts";
import { ErrorReporter } from "@/components/error-reporter";
import { HapticsListener } from "@/components/haptics-listener";
import { TigerWalletProvider } from "@/components/wallet-provider";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Tiger Trade — Solana perps & prediction markets terminal",
  description: "A Bloomberg-terminal-like stock workspace: dotted canvas, Yahoo Finance stocks from 🇺🇸 New York, 🇭🇰 Hong Kong, 🇨🇳 China and 🇮🇳 India, a full-size chart, and a 24-panel terminal view.",
  appleWebApp: { capable: true, statusBarStyle: "black", title: "Tiger Trade" },
  icons: { icon: "/icons/icon-192.png", apple: "/icons/apple-touch-icon.png" },
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // The canvas is dragged with touch; page pinch/double-tap zoom would
  // hijack those gestures. The canvas has its own zoom controls instead.
  maximumScale: 1,
  userScalable: false,
  themeColor: "#287AFF",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col">
        {/* Capture beforeinstallprompt as early as possible, so the Install
            button still appears even if Chrome fires it before React mounts.
            In-app browsers (WebViews) never fire it — the app then shows a
            hint to open the site in Chrome instead. */}
        <Script
          id="pwa-install-capture"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{
            __html: `window.addEventListener("beforeinstallprompt",function(e){e.preventDefault();window.__deferredInstallPrompt=e;});`,
          }}
        />
        <ThemeProvider><ErrorToastProvider><ErrorReporter><TigerWalletProvider>{children}</TigerWalletProvider></ErrorReporter></ErrorToastProvider></ThemeProvider>
        <RegisterSw />
        <HapticsListener />
      </body>
    </html>
  );
}
