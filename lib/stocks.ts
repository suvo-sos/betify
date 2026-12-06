export type Market = "New York" | "Hong Kong" | "China" | "India" | "Index" | "Other";

export function marketFlag(market: Market | string): string {
  switch (market) {
    case "New York":
      return "🇺🇸";
    case "Hong Kong":
      return "🇭🇰";
    case "China":
      return "🇨🇳";
    case "India":
      return "🇮🇳";
    case "Index":
      return "🌐";
    default:
      return "🌐";
  }
}

export interface Stock {
  symbol: string;
  name: string;
  exchange: string;
  market: Market;
  currency: string;
  domain: string;
  /** Business sector, e.g. "Auto", "Banking", "Technology". Used to match real competitors (same industry), not just same-market stocks. */
  sector?: string;
}

/** File name for the bundled logo SVG, e.g. "AAPL.svg", "0700_HK.svg". */
export function logoFile(symbol: string): string {
  return `${symbol.replace(/[^A-Za-z0-9]/g, "_")}.svg`;
}

export function logoPath(symbol: string): string {
  return `/logos/${logoFile(symbol)}`;
}

export const STOCKS: Stock[] = [
  // New York — NYSE / NASDAQ (24)
  { symbol: "AAPL", name: "Apple", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "apple.com", sector: "Technology" },
  { symbol: "MSFT", name: "Microsoft", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "microsoft.com", sector: "Technology" },
  { symbol: "NVDA", name: "NVIDIA", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "nvidia.com", sector: "Semiconductors" },
  { symbol: "AMZN", name: "Amazon", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "amazon.com", sector: "E-commerce" },
  { symbol: "GOOGL", name: "Alphabet", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "abc.xyz", sector: "Technology" },
  { symbol: "META", name: "Meta Platforms", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "meta.com", sector: "Technology" },
  { symbol: "TSLA", name: "Tesla", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "tesla.com", sector: "Auto" },
  { symbol: "NFLX", name: "Netflix", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "netflix.com", sector: "Media" },
  { symbol: "AMD", name: "Advanced Micro Devices", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "amd.com", sector: "Semiconductors" },
  { symbol: "JPM", name: "JPMorgan Chase", exchange: "NYSE", market: "New York", currency: "USD", domain: "jpmorganchase.com", sector: "Banking" },
  { symbol: "V", name: "Visa", exchange: "NYSE", market: "New York", currency: "USD", domain: "visa.com", sector: "Payments" },
  { symbol: "MA", name: "Mastercard", exchange: "NYSE", market: "New York", currency: "USD", domain: "mastercard.com", sector: "Payments" },
  { symbol: "UNH", name: "UnitedHealth Group", exchange: "NYSE", market: "New York", currency: "USD", domain: "unitedhealthgroup.com", sector: "Healthcare" },
  { symbol: "HD", name: "Home Depot", exchange: "NYSE", market: "New York", currency: "USD", domain: "homedepot.com", sector: "Retail" },
  { symbol: "PG", name: "Procter & Gamble", exchange: "NYSE", market: "New York", currency: "USD", domain: "pg.com", sector: "Consumer" },
  { symbol: "XOM", name: "Exxon Mobil", exchange: "NYSE", market: "New York", currency: "USD", domain: "exxonmobil.com", sector: "Energy" },
  { symbol: "CVX", name: "Chevron", exchange: "NYSE", market: "New York", currency: "USD", domain: "chevron.com", sector: "Energy" },
  { symbol: "BAC", name: "Bank of America", exchange: "NYSE", market: "New York", currency: "USD", domain: "bankofamerica.com", sector: "Banking" },
  { symbol: "WMT", name: "Walmart", exchange: "NYSE", market: "New York", currency: "USD", domain: "walmart.com", sector: "Retail" },
  { symbol: "DIS", name: "Walt Disney", exchange: "NYSE", market: "New York", currency: "USD", domain: "thewaltdisneycompany.com", sector: "Media" },
  { symbol: "COST", name: "Costco Wholesale", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "costco.com", sector: "Retail" },
  { symbol: "AVGO", name: "Broadcom", exchange: "NASDAQ", market: "New York", currency: "USD", domain: "broadcom.com", sector: "Semiconductors" },
  { symbol: "LLY", name: "Eli Lilly", exchange: "NYSE", market: "New York", currency: "USD", domain: "lilly.com", sector: "Healthcare" },
  { symbol: "CRM", name: "Salesforce", exchange: "NYSE", market: "New York", currency: "USD", domain: "salesforce.com", sector: "Technology" },
  // Hong Kong — HKEX (10)
  { symbol: "0700.HK", name: "Tencent Holdings", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "tencent.com", sector: "Technology" },
  { symbol: "9988.HK", name: "Alibaba Group", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "alibaba.com", sector: "E-commerce" },
  { symbol: "3690.HK", name: "Meituan", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "meituan.com", sector: "E-commerce" },
  { symbol: "9618.HK", name: "JD.com", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "jd.com", sector: "E-commerce" },
  { symbol: "1810.HK", name: "Xiaomi", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "mi.com", sector: "Technology" },
  { symbol: "1211.HK", name: "BYD Company", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "byd.com", sector: "Auto" },
  { symbol: "0941.HK", name: "China Mobile", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "chinamobileltd.com", sector: "Telecom" },
  { symbol: "0388.HK", name: "Hong Kong Exchanges", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "hkexgroup.com", sector: "Financials" },
  { symbol: "0005.HK", name: "HSBC Holdings", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "hsbc.com", sector: "Banking" },
  { symbol: "1299.HK", name: "AIA Group", exchange: "HKEX", market: "Hong Kong", currency: "HKD", domain: "aia.com", sector: "Insurance" },
  // China — SSE (8)
  { symbol: "600519.SS", name: "Kweichow Moutai", exchange: "SSE", market: "China", currency: "CNY", domain: "moutaichina.com", sector: "Consumer" },
  { symbol: "600036.SS", name: "China Merchants Bank", exchange: "SSE", market: "China", currency: "CNY", domain: "cmbchina.com", sector: "Banking" },
  { symbol: "601318.SS", name: "Ping An Insurance", exchange: "SSE", market: "China", currency: "CNY", domain: "pingan.com", sector: "Insurance" },
  { symbol: "600900.SS", name: "Yangtze Power", exchange: "SSE", market: "China", currency: "CNY", domain: "cypc.com.cn", sector: "Utilities" },
  { symbol: "601888.SS", name: "China Tourism Group", exchange: "SSE", market: "China", currency: "CNY", domain: "ctg.com.cn", sector: "Consumer" },
  { symbol: "600276.SS", name: "Hengrui Medicine", exchange: "SSE", market: "China", currency: "CNY", domain: "hrmedicine.com", sector: "Healthcare" },
  { symbol: "600030.SS", name: "CITIC Securities", exchange: "SSE", market: "China", currency: "CNY", domain: "citics.com", sector: "Financials" },
  { symbol: "601166.SS", name: "Industrial Bank", exchange: "SSE", market: "China", currency: "CNY", domain: "cib.com.cn", sector: "Banking" },
  // China — SZSE (7)
  { symbol: "300750.SZ", name: "CATL", exchange: "SZSE", market: "China", currency: "CNY", domain: "catl.com", sector: "Batteries" },
  { symbol: "000001.SZ", name: "Ping An Bank", exchange: "SZSE", market: "China", currency: "CNY", domain: "bank.pingan.com", sector: "Banking" },
  { symbol: "002594.SZ", name: "BYD Company", exchange: "SZSE", market: "China", currency: "CNY", domain: "byd.com", sector: "Auto" },
  { symbol: "300059.SZ", name: "East Money", exchange: "SZSE", market: "China", currency: "CNY", domain: "eastmoney.com", sector: "Financials" },
  { symbol: "000858.SZ", name: "Wuliangye Yibin", exchange: "SZSE", market: "China", currency: "CNY", domain: "wuliangye.com.cn", sector: "Consumer" },
  { symbol: "002415.SZ", name: "Hikvision", exchange: "SZSE", market: "China", currency: "CNY", domain: "hikvision.com", sector: "Technology" },
  { symbol: "000333.SZ", name: "Midea Group", exchange: "SZSE", market: "China", currency: "CNY", domain: "midea.com", sector: "Consumer" },
  // India — NSE (14)
  { symbol: "RELIANCE.NS", name: "Reliance Industries", exchange: "NSE", market: "India", currency: "INR", domain: "ril.com", sector: "Energy" },
  { symbol: "TCS.NS", name: "Tata Consultancy Services", exchange: "NSE", market: "India", currency: "INR", domain: "tcs.com", sector: "Technology" },
  { symbol: "INFY.NS", name: "Infosys", exchange: "NSE", market: "India", currency: "INR", domain: "infosys.com", sector: "Technology" },
  { symbol: "HDFCBANK.NS", name: "HDFC Bank", exchange: "NSE", market: "India", currency: "INR", domain: "hdfcbank.com", sector: "Banking" },
  { symbol: "ICICIBANK.NS", name: "ICICI Bank", exchange: "NSE", market: "India", currency: "INR", domain: "icicibank.com", sector: "Banking" },
  { symbol: "SBIN.NS", name: "State Bank of India", exchange: "NSE", market: "India", currency: "INR", domain: "sbi.co.in", sector: "Banking" },
  { symbol: "BHARTIARTL.NS", name: "Bharti Airtel", exchange: "NSE", market: "India", currency: "INR", domain: "airtel.in", sector: "Telecom" },
  { symbol: "ITC.NS", name: "ITC Limited", exchange: "NSE", market: "India", currency: "INR", domain: "itcportal.com", sector: "Consumer" },
  { symbol: "HINDUNILVR.NS", name: "Hindustan Unilever", exchange: "NSE", market: "India", currency: "INR", domain: "hul.co.in", sector: "Consumer" },
  { symbol: "TATAMOTORS.NS", name: "Tata Motors", exchange: "NSE", market: "India", currency: "INR", domain: "tatamotors.com", sector: "Auto" },
  { symbol: "KOTAKBANK.NS", name: "Kotak Mahindra Bank", exchange: "NSE", market: "India", currency: "INR", domain: "kotak.com", sector: "Banking" },
  { symbol: "AXISBANK.NS", name: "Axis Bank", exchange: "NSE", market: "India", currency: "INR", domain: "axisbank.com", sector: "Banking" },
  { symbol: "LT.NS", name: "Larsen & Toubro", exchange: "NSE", market: "India", currency: "INR", domain: "larsentoubro.com", sector: "Industrials" },
  { symbol: "MARUTI.NS", name: "Maruti Suzuki", exchange: "NSE", market: "India", currency: "INR", domain: "marutisuzuki.com", sector: "Auto" },
  { symbol: "M&M.NS", name: "Mahindra & Mahindra", exchange: "NSE", market: "India", currency: "INR", domain: "mahindra.com", sector: "Auto" },
  // India — BSE (6)
  { symbol: "500325.BO", name: "Reliance Industries", exchange: "BSE", market: "India", currency: "INR", domain: "ril.com", sector: "Energy" },
  { symbol: "500180.BO", name: "HDFC Bank", exchange: "BSE", market: "India", currency: "INR", domain: "hdfcbank.com", sector: "Banking" },
  { symbol: "532540.BO", name: "Tata Consultancy Services", exchange: "BSE", market: "India", currency: "INR", domain: "tcs.com", sector: "Technology" },
  { symbol: "500209.BO", name: "Infosys", exchange: "BSE", market: "India", currency: "INR", domain: "infosys.com", sector: "Technology" },
  { symbol: "500875.BO", name: "ITC Limited", exchange: "BSE", market: "India", currency: "INR", domain: "itcportal.com", sector: "Consumer" },
  { symbol: "532215.BO", name: "Axis Bank", exchange: "BSE", market: "India", currency: "INR", domain: "axisbank.com", sector: "Banking" },
  // Indices (8)
  { symbol: "^GSPC", name: "S&P 500", exchange: "Index", market: "Index", currency: "USD", domain: "spglobal.com" },
  { symbol: "^DJI", name: "Dow Jones Industrial", exchange: "Index", market: "Index", currency: "USD", domain: "spglobal.com" },
  { symbol: "^IXIC", name: "NASDAQ Composite", exchange: "Index", market: "Index", currency: "USD", domain: "nasdaq.com" },
  { symbol: "^HSI", name: "Hang Seng Index", exchange: "Index", market: "Index", currency: "HKD", domain: "hsi.com.hk" },
  { symbol: "^NSEI", name: "NIFTY 50", exchange: "Index", market: "Index", currency: "INR", domain: "nseindia.com" },
  { symbol: "^BSESN", name: "S&P BSE SENSEX", exchange: "Index", market: "Index", currency: "INR", domain: "bseindia.com" },
  { symbol: "^FTSE", name: "FTSE 100", exchange: "Index", market: "Index", currency: "GBP", domain: "lseg.com" },
  { symbol: "^N225", name: "Nikkei 225", exchange: "Index", market: "Index", currency: "JPY", domain: "nikkei.com" },
];

export function stockBySymbol(symbol: string): Stock | undefined {
  return STOCKS.find((s) => s.symbol === symbol);
}

/** Infer which market a Yahoo exchange code / display name belongs to. */
export function inferMarket(exchange: string, exchDisp: string, quoteType: string): Market {
  if (quoteType === "INDEX") return "Index";
  const ex = exchange.toUpperCase();
  const disp = exchDisp.toLowerCase();
  if (["NMS", "NASDAQ", "NYQ", "NYSE", "NGM", "PCX", "ASE", "BTS", "ARC"].includes(ex)) return "New York";
  if (["HKG", "HKEX"].includes(ex)) return "Hong Kong";
  if (["SHH", "SSE", "SHE", "SZSE"].includes(ex)) return "China";
  if (["NSI", "NSE", "BSE", "BOM"].includes(ex)) return "India";
  if (disp.includes("nasdaq") || disp.includes("nyse")) return "New York";
  if (disp.includes("hong kong")) return "Hong Kong";
  if (disp.includes("shanghai") || disp.includes("shenzhen")) return "China";
  if (disp.includes("nse") || disp.includes("bse") || disp.includes("india")) return "India";
  return "Other";
}

export function currencyForMarket(market: Market): string {
  switch (market) {
    case "New York":
    case "Index":
      return "USD";
    case "Hong Kong":
      return "HKD";
    case "China":
      return "CNY";
    case "India":
      return "INR";
    default:
      return "";
  }
}

/** Map a Yahoo symbol to a TradingView symbol (for external chart links). */
export function toTradingViewSymbol(symbol: string): string {
  const special: Record<string, string> = {
    "^GSPC": "SP:SPX",
    "^DJI": "DJ:DJI",
    "^IXIC": "NASDAQ:IXIC",
    "^HSI": "HSI:HSI",
    "^NSEI": "NSE:NIFTY",
    "^BSESN": "BSE:SENSEX",
    "^FTSE": "FTSE:UKX",
    "^N225": "TVC:NI225",
  };
  if (special[symbol]) return special[symbol];
  const base = symbol.split(".")[0];
  const suffix = symbol.split(".")[1]?.toUpperCase();
  // Infer from the Yahoo suffix first, so tickers found by live search
  // (not in the bundled 77) still map correctly.
  if (suffix === "HK") return `HKEX:${base}`;
  if (suffix === "SS") return `SSE:${base}`;
  if (suffix === "SZ") return `SZSE:${base}`;
  if (suffix === "NS") return `NSE:${base}`;
  if (suffix === "BO") return `BSE:${base}`;
  const stock = stockBySymbol(symbol);
  if (!stock) return symbol;
  if (stock.exchange === "HKEX") return `HKEX:${base}`;
  if (stock.exchange === "SSE") return `SSE:${base}`;
  if (stock.exchange === "SZSE") return `SZSE:${base}`;
  if (stock.exchange === "NSE") return `NSE:${base}`;
  if (stock.exchange === "BSE") return `BSE:${base}`;
  return `${stock.exchange}:${base}`;
}

export function yahooUrl(symbol: string): string {
  return `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`;
}

export function tradingViewUrl(symbol: string): string {
  return `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(toTradingViewSymbol(symbol))}`;
}
