/**
 * Solana coins listed on the Home Page (one by one). Yahoo symbols are
 * used to fetch live prices via /api/coins — Yahoo is the one price
 * source that works from the Cloudflare Worker (CoinGecko blocks Worker
 * IPs, Binance is geo-blocked). iconUrl is the real coin logo from
 * CoinGecko's image CDN — the browser loads it directly, so it isn't
 * affected by the Worker IP block. (Logos fetched once from CoinGecko's
 * markets endpoint; DRIFT's CoinGecko id is drift-protocol.)
 */
export type CoinDef = {
  symbol: string;
  name: string;
  yahooSymbol: string;
  iconUrl: string;
};

export const COINS: CoinDef[] = [
  {
    symbol: "SOL",
    name: "Solana",
    yahooSymbol: "SOL-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/4128/small/solana.png?1718769756",
  },
  {
    symbol: "BTC",
    name: "Bitcoin",
    yahooSymbol: "BTC-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/1/small/bitcoin.png?1696501400",
  },
  {
    symbol: "ETH",
    name: "Ethereum",
    yahooSymbol: "ETH-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/279/small/ethereum.png?1696501628",
  },
  {
    symbol: "JUP",
    name: "Jupiter",
    yahooSymbol: "JUP-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/10351/small/logo512.png?1696510352",
  },
  {
    symbol: "BONK",
    name: "Bonk",
    yahooSymbol: "BONK-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/28600/small/bonk.jpg?1696527587",
  },
  {
    symbol: "WIF",
    name: "dogwifhat",
    yahooSymbol: "WIF-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/33566/small/dogwifhat.jpg?1702499428",
  },
  {
    symbol: "RAY",
    name: "Raydium",
    yahooSymbol: "RAY-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/13928/small/PSigc4ie_400x400.jpg?1696513668",
  },
  {
    symbol: "PYTH",
    name: "Pyth Network",
    yahooSymbol: "PYTH-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/31924/small/pyth.png?1701245725",
  },
  {
    symbol: "ORCA",
    name: "Orca",
    yahooSymbol: "ORCA-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/17547/small/Orca_Logo.png?1696517083",
  },
  {
    symbol: "RENDER",
    name: "Render",
    yahooSymbol: "RENDER-USD",
    iconUrl:
      "https://coin-images.coingecko.com/coins/images/11636/small/rndr.png?1696511529",
  },
];
// NOTE: DRIFT and POPCAT were dropped — Yahoo has no DRIFT-USD or
// POPCAT-USD pair, so their prices came back blank. Re-add them only
// when a price source that lists them is wired in.

export type CoinQuote = {
  symbol: string;
  name: string;
  /** Empty when the coin has no CoinGecko logo — the UI falls back to a letter avatar. */
  iconUrl: string;
  price: number | null;
  change24h: number | null;
};

/** A coin the user added from the Home search bar (Yahoo symbol + name). */
export type AddedCoin = {
  symbol: string;
  name: string;
  yahooSymbol: string;
};

const ADDED_COINS_KEY = "tiger-trade-added-coins";

export function loadAddedCoins(): AddedCoin[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(ADDED_COINS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is AddedCoin =>
        typeof c === "object" &&
        c !== null &&
        typeof (c as AddedCoin).symbol === "string" &&
        typeof (c as AddedCoin).name === "string" &&
        typeof (c as AddedCoin).yahooSymbol === "string"
    );
  } catch {
    return [];
  }
}

export function saveAddedCoins(coins: AddedCoin[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(ADDED_COINS_KEY, JSON.stringify(coins));
  } catch {
    // storage full or unavailable — the list just won't persist
  }
}

/** Display symbol for a Yahoo symbol: "DOGE-USD" -> "DOGE", "AAPL" -> "AAPL". */
export function displaySymbol(yahooSymbol: string): string {
  return yahooSymbol.replace(/-USD$/i, "").toUpperCase();
}
