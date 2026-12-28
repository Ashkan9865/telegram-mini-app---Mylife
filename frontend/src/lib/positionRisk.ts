/**
 * Position sizing by risk (phase 14) + market-scoped symbol catalog.
 *
 * Formulas (all USDT, fee = one-way rate applied on entry AND exit):
 *   riskUsd    = balance * riskPct / 100
 *   lossPerQty = |entry - stopLoss| + entry*fee + stopLoss*fee
 *   qty        = riskUsd / lossPerQty
 *   orderValue = qty * entry          (حجم سرمایه درگیر در پوزیشن)
 *   margin     = orderValue / leverage (سرمایه‌ای که واقعاً می‌گذاری)
 * So hitting SL loses ~riskUsd including both fees, not riskUsd + fees.
 */
export interface PositionRiskInput {
  balance: number | null;
  entry: number | null;
  stopLoss: number | null;
  riskPct: number | null;
  leverage: number | null;
  feePct: number | null;
}
export interface PositionRiskResult {
  riskUsd: number;
  qty: number;
  orderValueUsdt: number;
  marginUsdt: number;
  marginPctOfBalance: number;
  slDistancePct: number;
  estEntryFeeUsdt: number;
  estExitFeeAtSlUsdt: number;
  estLossAtSlUsdt: number;
}

export function calcPositionRisk(i: PositionRiskInput): PositionRiskResult | null {
  const { balance, entry, stopLoss, riskPct, leverage, feePct } = i;
  if (
    balance === null || entry === null || stopLoss === null || riskPct === null ||
    leverage === null || feePct === null ||
    !(balance > 0) || !(entry > 0) || !(stopLoss > 0) || entry === stopLoss ||
    !(riskPct > 0) || riskPct > 100 || !(leverage >= 1) || !(feePct >= 0)
  ) return null;
  const fee = feePct / 100;
  const riskUsd = balance * (riskPct / 100);
  const slDist = Math.abs(entry - stopLoss);
  const lossPerQty = slDist + entry * fee + stopLoss * fee;
  if (!(lossPerQty > 0)) return null;
  const qty = riskUsd / lossPerQty;
  const orderValueUsdt = qty * entry;
  const marginUsdt = orderValueUsdt / leverage;
  return {
    riskUsd,
    qty,
    orderValueUsdt,
    marginUsdt,
    marginPctOfBalance: (marginUsdt / balance) * 100,
    slDistancePct: (slDist / entry) * 100,
    estEntryFeeUsdt: orderValueUsdt * fee,
    estExitFeeAtSlUsdt: qty * stopLoss * fee,
    estLossAtSlUsdt: qty * slDist + orderValueUsdt * fee + qty * stopLoss * fee,
  };
}

export type MarketType = "crypto" | "commodity" | "forex" | "stock" | "index" | "other";

/** Built-in fallback catalog; user lists (trading_variables) merge over it. */
export const SYMBOL_CATALOG: Record<Exclude<MarketType, "other">, { value: string; label: string }[]> = {
  crypto: ([
    ["BTCUSDT", "BTC"], ["ETHUSDT", "ETH"], ["SOLUSDT", "SOL"], ["BNBUSDT", "BNB"],
    ["XRPUSDT", "XRP"], ["ADAUSDT", "ADA"], ["DOGEUSDT", "DOGE"], ["AVAXUSDT", "AVAX"],
    ["LINKUSDT", "LINK"], ["DOTUSDT", "DOT"], ["LTCUSDT", "LTC"], ["NEARUSDT", "NEAR"],
    ["APTUSDT", "APT"], ["ARBUSDT", "ARB"], ["OPUSDT", "OP"], ["SUIUSDT", "SUI"],
    ["PEPEUSDT", "PEPE"], ["TONUSDT", "TON"], ["TRXUSDT", "TRX"], ["ATOMUSDT", "ATOM"],
    ["INJUSDT", "INJ"], ["FILUSDT", "FIL"], ["AAVEUSDT", "AAVE"], ["UNIUSDT", "UNI"],
    ["ENAUSDT", "ENA"], ["TAOUSDT", "TAO"], ["FETUSDT", "FET"], ["RENDERUSDT", "RENDER"],
  ] as [string,string][]).map(([value, label]) => ({ value, label })),
  commodity: ([
    ["XAUUSD", "Gold (XAU) طلا"], ["XAGUSD", "Silver (XAG) نقره"],
    ["XPTUSD", "Platinum (XPT)"], ["XPDUSD", "Palladium (XPD)"],
    ["HG", "Copper (HG) مس"], ["CL", "Crude Oil WTI نفت"], ["BZ", "Brent نفت برنت"],
    ["NG", "Natural Gas گاز"], ["ZC", "Corn ذرت"], ["ZW", "Wheat گندم"],
    ["ZS", "Soybean سویا"], ["KC", "Coffee قهوه"], ["SB", "Sugar شکر"], ["CC", "Cocoa کاکائو"],
  ] as [string,string][]).map(([value, label]) => ({ value, label })),
  forex: ([
    ["EURUSD", "EUR/USD"], ["GBPUSD", "GBP/USD"], ["USDJPY", "USD/JPY"],
    ["USDCHF", "USD/CHF"], ["AUDUSD", "AUD/USD"], ["USDCAD", "USD/CAD"],
    ["NZDUSD", "NZD/USD"], ["EURGBP", "EUR/GBP"], ["EURJPY", "EUR/JPY"],
    ["GBPJPY", "GBP/JPY"], ["AUDJPY", "AUD/JPY"], ["EURCHF", "EUR/CHF"],
  ] as [string,string][]).map(([value, label]) => ({ value, label })),
  stock: ([
    ["AAPL", "Apple"], ["MSFT", "Microsoft"], ["NVDA", "NVIDIA"], ["AMZN", "Amazon"],
    ["GOOGL", "Alphabet"], ["META", "Meta"], ["TSLA", "Tesla"], ["AMD", "AMD"],
    ["NFLX", "Netflix"], ["AVGO", "Broadcom"],
  ] as [string,string][]).map(([value, label]) => ({ value, label })),
  index: ([
    ["NAS100", "NASDAQ 100"], ["SPX500", "S&P 500"], ["US30", "Dow Jones 30"],
    ["GER40", "DAX 40"], ["UK100", "FTSE 100"], ["JP225", "Nikkei 225"],
  ] as [string,string][]).map(([value, label]) => ({ value, label })),
};

export function catalogMarketOf(symbol: string): MarketType | null {
  const s = symbol.trim().toUpperCase();
  for (const [market, list] of Object.entries(SYMBOL_CATALOG)) {
    if (list.some((x) => x.value === s)) return market as MarketType;
  }
  return null;
}

export interface SymbolOption { value: string; label: string; market?: string }

/**
 * Symbols for ONE market only. User variables carry meta.market_type;
 * unclassified ones are classified by the built-in catalog, and truly
 * unknown custom symbols appear only under "other" (never leak into
 * commodity/forex/...). Built-in catalog fills gaps so a market is never
 * empty just because its seeds were not in the DB yet.
 */
export function symbolsForMarket(
  market: MarketType | "",
  userSymbols: { value: string; label?: string; meta?: Record<string, unknown> }[]
): SymbolOption[] {
  const seen = new Set<string>();
  const out: SymbolOption[] = [];
  const push = (value: string, label: string, m?: string) => {
    const key = value.trim().toUpperCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({ value: key, label: label || key, market: m });
  };
  for (const v of userSymbols) {
    const metaMarket = typeof v.meta?.market_type === "string" ? (v.meta.market_type as string) : null;
    const m = metaMarket ?? catalogMarketOf(v.value) ?? "other";
    if (market === "" || m === market) push(v.value, v.label || v.value, m);
  }
  if (market !== "" && market !== "other") {
    for (const c of SYMBOL_CATALOG[market]) push(c.value, c.label, market);
  }
  if (market === "") {
    for (const [m, list] of Object.entries(SYMBOL_CATALOG))
      for (const c of list) push(c.value, c.label, m);
  }
  return out;
}
