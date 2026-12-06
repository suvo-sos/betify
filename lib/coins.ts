/**
 * Solana coins listed on the Home Page (one by one). CoinGecko ids are
 * used to fetch live prices via /api/coins (no key needed).
 */
export type CoinDef = {
  symbol: string;
  name: string;
  coingeckoId: string;
};

export const COINS: CoinDef[] = [
  { symbol: "SOL", name: "Solana", coingeckoId: "solana" },
  { symbol: "BTC", name: "Bitcoin", coingeckoId: "bitcoin" },
  { symbol: "ETH", name: "Ethereum", coingeckoId: "ethereum" },
  { symbol: "JUP", name: "Jupiter", coingeckoId: "jupiter" },
  { symbol: "BONK", name: "Bonk", coingeckoId: "bonk" },
  { symbol: "WIF", name: "dogwifhat", coingeckoId: "dogwifcoin" },
  { symbol: "RAY", name: "Raydium", coingeckoId: "raydium" },
  { symbol: "PYTH", name: "Pyth Network", coingeckoId: "pyth-network" },
  { symbol: "ORCA", name: "Orca", coingeckoId: "orca" },
  { symbol: "DRIFT", name: "Drift", coingeckoId: "drift" },
  { symbol: "RENDER", name: "Render", coingeckoId: "render-token" },
  { symbol: "POPCAT", name: "Popcat", coingeckoId: "popcat" },
];

export type CoinQuote = {
  symbol: string;
  name: string;
  price: number | null;
  change24h: number | null;
};
