import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { ThemeProvider } from "@/components/theme-provider";
import { RegisterSw } from "@/components/register-sw";
import { ErrorToastProvider } from "@/components/error-toasts";
import { ErrorReporter } from "@/components/error-reporter";
import { HapticsListener } from "@/components/haptics-listener";
import { BetifyWalletProvider } from "@/components/wallet-provider";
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
  title: "Betify — Solana prediction markets. Bet on what you believe.",
  description: "Betify — Solana prediction markets. Bet on what you believe.",
  appleWebApp: { capable: true, statusBarStyle: "black", title: "Betify" },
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
  themeColor: "#2391FF",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      suppressHydrationWarning
    >
      <body className="min-h-full flex flex-col">
        <ThemeProvider><ErrorToastProvider><ErrorReporter><BetifyWalletProvider>{children}</BetifyWalletProvider></ErrorReporter></ErrorToastProvider></ThemeProvider>
        <RegisterSw />
        <HapticsListener />
      </body>
    </html>
  );
}
