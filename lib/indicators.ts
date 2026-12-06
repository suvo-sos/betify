import type { Candle } from "@/lib/stats";

// Technical indicators, shared by the chart (components/terminal-chart.tsx)
// and the AI agent's chart-analysis tool. One implementation, so the chart
// and the agent's numbers always agree.

export function computeSMA(candles: Candle[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].c;
    if (i >= period) sum -= candles[i - period].c;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function computeEMA(candles: Candle[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  const k = 2 / (period + 1);
  let ema: number | null = null;
  for (let i = 0; i < candles.length; i++) {
    if (i < period - 1) continue;
    if (ema == null) {
      let sum = 0;
      for (let j = i - period + 1; j <= i; j++) sum += candles[j].c;
      ema = sum / period;
    } else {
      ema = candles[i].c * k + ema * (1 - k);
    }
    out[i] = ema;
  }
  return out;
}

export function computeRSI(candles: Candle[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(candles.length).fill(null);
  if (candles.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = candles[i].c - candles[i - 1].c;
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < candles.length; i++) {
    const d = candles[i].c - candles[i - 1].c;
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

export function computeMACD(candles: Candle[]): {
  macd: (number | null)[];
  signal: (number | null)[];
  histogram: (number | null)[];
} {
  const fast = computeEMA(candles, 12);
  const slow = computeEMA(candles, 26);
  const macd: (number | null)[] = candles.map((_, i) =>
    fast[i] != null && slow[i] != null ? (fast[i] as number) - (slow[i] as number) : null,
  );
  // Signal line: 9-period EMA of the MACD line.
  const signal: (number | null)[] = new Array(candles.length).fill(null);
  const k = 2 / (9 + 1);
  let ema: number | null = null;
  let count = 0;
  for (let i = 0; i < candles.length; i++) {
    if (macd[i] == null) continue;
    count++;
    if (count < 9) continue;
    if (ema == null) {
      let sum = 0;
      let n = 0;
      for (let j = i - 8; j <= i; j++) {
        if (macd[j] != null) {
          sum += macd[j] as number;
          n++;
        }
      }
      ema = n > 0 ? sum / n : null;
    } else {
      ema = (macd[i] as number) * k + ema * (1 - k);
    }
    signal[i] = ema;
  }
  const histogram = macd.map((m, i) =>
    m != null && signal[i] != null ? m - (signal[i] as number) : null,
  );
  return { macd, signal, histogram };
}

export function computeBollinger(
  candles: Candle[],
  period = 20,
  mult = 2,
): { upper: (number | null)[]; middle: (number | null)[]; lower: (number | null)[] } {
  const middle = computeSMA(candles, period);
  const upper: (number | null)[] = new Array(candles.length).fill(null);
  const lower: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i++) {
    const m = middle[i];
    if (m == null) continue;
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) sumSq += (candles[j].c - m) ** 2;
    const sd = Math.sqrt(sumSq / period);
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { upper, middle, lower };
}
