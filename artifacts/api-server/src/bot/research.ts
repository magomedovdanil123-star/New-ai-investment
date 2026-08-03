import { getCandles, getTopStocks, type Candle, type StockQuote } from "./moex";

type Nullable = number | null;

export type FeatureRow = Candle & {
  priceChange1: Nullable;
  priceChange3: Nullable;
  priceChange5: Nullable;
  acceleration: Nullable;
  distanceToHigh: Nullable;
  distanceToLow: Nullable;
  bodySize: number;
  upperShadow: number;
  lowerShadow: number;
  candleRange: number;
  bodyToRange: Nullable;
  greenStreak: number;
  redStreak: number;
  isDoji: boolean;
  isHammer: boolean;
  isEngulfing: boolean;
  isInsideBar: boolean;
  isOutsideBar: boolean;
  averageVolume20: Nullable;
  relativeVolume: Nullable;
  volumeSpike: boolean;
  atr: Nullable;
  volatilityChange: Nullable;
  ema20: Nullable;
  ema50: Nullable;
  ema200: Nullable;
  rsi: Nullable;
  macd: Nullable;
  macdSignal: Nullable;
  macdHistogram: Nullable;
  bollingerUpper: Nullable;
  bollingerMiddle: Nullable;
  bollingerLower: Nullable;
  adx: Nullable;
  vwap: Nullable;
};

export type PatternResult = {
  ticker: string;
  condition: string;
  forwardDays: number;
  occurrences: number;
  trainOccurrences: number;
  testOccurrences: number;
  successRate: number;
  testSuccessRate: number;
  averageProfit: number;
  averageLoss: number;
  profitFactor: number;
  maxProfit: number;
  maxLoss: number;
};

export type ResearchResult = {
  ticker: string;
  candles: number;
  features: FeatureRow[];
  patterns: PatternResult[];
  generatedAt: string;
};

export type CorrelationResult = {
  ticker: string;
  correlation: number;
  observations: number;
};

export type LeaderResult = {
  leader: string;
  follower: string;
  lagDays: number;
  correlation: number;
};

const researchCache = new Map<string, ResearchResult>();

function average(values: number[]): Nullable {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

function rollingAverage(values: Array<Nullable>, period: number): Array<Nullable> {
  return values.map((_, index) => {
    if (index < period - 1) return null;
    const window = values.slice(index - period + 1, index + 1);
    if (window.some((value) => value === null)) return null;
    return average(window as number[]);
  });
}

function exponentialAverage(values: Array<Nullable>, period: number): Array<Nullable> {
  const result: Array<Nullable> = Array(values.length).fill(null);
  const seedValues = values.slice(0, period);
  if (seedValues.some((value) => value === null)) return result;

  let previous = average(seedValues as number[]);
  result[period - 1] = previous;
  const multiplier = 2 / (period + 1);
  for (let index = period; index < values.length; index += 1) {
    const value = values[index];
    if (previous === null || value === null) continue;
    previous = (value - previous) * multiplier + previous;
    result[index] = previous;
  }
  return result;
}

function relativeChange(values: number[], period: number): Array<Nullable> {
  return values.map((value, index) => {
    const previous = values[index - period];
    return previous === undefined || previous === 0 ? null : ((value / previous) - 1) * 100;
  });
}

function calculateRsi(closes: number[], period: number): Array<Nullable> {
  const gains: Array<Nullable> = closes.map((close, index) =>
    index === 0 ? null : Math.max(close - closes[index - 1], 0),
  );
  const losses: Array<Nullable> = closes.map((close, index) =>
    index === 0 ? null : Math.max(closes[index - 1] - close, 0),
  );
  return closes.map((_, index) => {
    if (index < period) return null;
    const gain = average(gains.slice(index - period + 1, index + 1) as number[]);
    const loss = average(losses.slice(index - period + 1, index + 1) as number[]);
    if (gain === null || loss === null) return null;
    if (loss === 0) return 100;
    return 100 - 100 / (1 + gain / loss);
  });
}

function calculateAdx(candles: Candle[], period: number): Array<Nullable> {
  const trueRanges: number[] = [];
  const positiveMoves: number[] = [];
  const negativeMoves: number[] = [];

  candles.forEach((candle, index) => {
    const previous = candles[index - 1];
    if (!previous) {
      trueRanges.push(candle.high - candle.low);
      positiveMoves.push(0);
      negativeMoves.push(0);
      return;
    }
    trueRanges.push(
      Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close)),
    );
    const upMove = candle.high - previous.high;
    const downMove = previous.low - candle.low;
    positiveMoves.push(upMove > downMove && upMove > 0 ? upMove : 0);
    negativeMoves.push(downMove > upMove && downMove > 0 ? downMove : 0);
  });

  const atr = rollingAverage(trueRanges, period);
  const positiveAverage = rollingAverage(positiveMoves, period);
  const negativeAverage = rollingAverage(negativeMoves, period);
  const directionalIndex: Array<Nullable> = candles.map((_, index) => {
    const range = atr[index];
    const positive = positiveAverage[index];
    const negative = negativeAverage[index];
    if (range === null || positive === null || negative === null || range === 0) return null;
    const plus = (positive / range) * 100;
    const minus = (negative / range) * 100;
    return plus + minus === 0 ? 0 : (Math.abs(plus - minus) / (plus + minus)) * 100;
  });
  return rollingAverage(directionalIndex, period);
}

function cumulativeVwap(candles: Candle[]): Array<Nullable> {
  let value = 0;
  let volume = 0;
  return candles.map((candle) => {
    const typicalPrice = (candle.high + candle.low + candle.close) / 3;
    value += typicalPrice * candle.volume;
    volume += candle.volume;
    return volume === 0 ? null : value / volume;
  });
}

export function calculateFeatures(candles: Candle[]): FeatureRow[] {
  if (candles.length === 0) return [];
  const closes = candles.map((candle) => candle.close);
  const volumes = candles.map((candle) => candle.volume);
  const changes1 = relativeChange(closes, 1);
  const changes3 = relativeChange(closes, 3);
  const changes5 = relativeChange(closes, 5);
  const trueRanges = candles.map((candle, index) => {
    const previous = candles[index - 1];
    return previous
      ? Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close))
      : candle.high - candle.low;
  });
  const atr = rollingAverage(trueRanges, 14);
  const ema20 = exponentialAverage(closes, 20);
  const ema50 = exponentialAverage(closes, 50);
  const ema200 = exponentialAverage(closes, 200);
  const macdFast = exponentialAverage(closes, 12);
  const macdSlow = exponentialAverage(closes, 26);
  const macd = closes.map((_, index) =>
    macdFast[index] !== null && macdSlow[index] !== null ? macdFast[index]! - macdSlow[index]! : null,
  );
  const macdSignal = exponentialAverage(macd, 9);
  const averageVolumes = rollingAverage(volumes, 20);
  const rsi = calculateRsi(closes, 14);
  const adx = calculateAdx(candles, 14);
  const vwap = cumulativeVwap(candles);
  const bollingerMiddle = rollingAverage(closes, 20);
  const bollingerUpper = bollingerMiddle.map((middle, index) => {
    if (middle === null || index < 19) return null;
    const window = closes.slice(index - 19, index + 1);
    const deviation = Math.sqrt(average(window.map((value) => (value - middle) ** 2)) ?? 0);
    return middle + deviation * 2;
  });
  const bollingerLower = bollingerMiddle.map((middle, index) => {
    if (middle === null || index < 19) return null;
    const window = closes.slice(index - 19, index + 1);
    const deviation = Math.sqrt(average(window.map((value) => (value - middle) ** 2)) ?? 0);
    return middle - deviation * 2;
  });

  let greenStreak = 0;
  let redStreak = 0;
  return candles.map((candle, index) => {
    const bodySize = Math.abs(candle.close - candle.open);
    const upperShadow = candle.high - Math.max(candle.open, candle.close);
    const lowerShadow = Math.min(candle.open, candle.close) - candle.low;
    const candleRange = candle.high - candle.low;
    const bodyToRange = candleRange === 0 ? null : bodySize / candleRange;
    const isGreen = candle.close > candle.open;
    const isRed = candle.close < candle.open;
    greenStreak = isGreen ? greenStreak + 1 : 0;
    redStreak = isRed ? redStreak + 1 : 0;
    const previous = candles[index - 1];
    const previousBody = previous ? Math.abs(previous.close - previous.open) : 0;
    const highs = candles.slice(Math.max(0, index - 19), index + 1).map((item) => item.high);
    const lows = candles.slice(Math.max(0, index - 19), index + 1).map((item) => item.low);
    const relativeVolume =
      averageVolumes[index] === null || averageVolumes[index] === 0 ? null : candle.volume / averageVolumes[index]!;
    return {
      ...candle,
      priceChange1: changes1[index],
      priceChange3: changes3[index],
      priceChange5: changes5[index],
      acceleration:
        changes5[index] !== null && changes1[index] !== null ? changes5[index]! - changes1[index]! : null,
      distanceToHigh: ((candle.close - Math.max(...highs)) / Math.max(...highs)) * 100,
      distanceToLow: ((candle.close - Math.min(...lows)) / Math.min(...lows)) * 100,
      bodySize,
      upperShadow,
      lowerShadow,
      candleRange,
      bodyToRange,
      greenStreak,
      redStreak,
      isDoji: bodyToRange !== null && bodyToRange < 0.1 && candleRange > 0,
      isHammer: lowerShadow > bodySize * 2 && upperShadow < bodySize * 0.3,
      isEngulfing: Boolean(previous && bodySize > previousBody * 1.5 && isGreen !== previous.close > previous.open),
      isInsideBar: Boolean(previous && candle.high < previous.high && candle.low > previous.low),
      isOutsideBar: Boolean(previous && candle.high > previous.high && candle.low < previous.low),
      averageVolume20: averageVolumes[index],
      relativeVolume,
      volumeSpike: relativeVolume !== null && relativeVolume > 2,
      atr: atr[index],
      volatilityChange:
        atr[index] !== null && atr[index - 1] !== null && atr[index - 1] !== 0
          ? ((atr[index]! / atr[index - 1]!) - 1) * 100
          : null,
      ema20: ema20[index],
      ema50: ema50[index],
      ema200: ema200[index],
      rsi: rsi[index],
      macd: macd[index],
      macdSignal: macdSignal[index],
      macdHistogram:
        macd[index] !== null && macdSignal[index] !== null ? macd[index]! - macdSignal[index]! : null,
      bollingerUpper: bollingerUpper[index],
      bollingerMiddle: bollingerMiddle[index],
      bollingerLower: bollingerLower[index],
      adx: adx[index],
      vwap: vwap[index],
    };
  });
}

type Condition = {
  label: string;
  test: (row: FeatureRow) => boolean;
  group: string;
};

function conditions(): Condition[] {
  return [
    { label: "объём > 1.5x среднего", group: "volume", test: (row) => (row.relativeVolume ?? 0) > 1.5 },
    { label: "всплеск объёма", group: "volume", test: (row) => row.volumeSpike },
    { label: "EMA20 выше EMA50", group: "trend", test: (row) => row.ema20 !== null && row.ema50 !== null && row.ema20 > row.ema50 },
    { label: "EMA50 выше EMA200", group: "trend", test: (row) => row.ema50 !== null && row.ema200 !== null && row.ema50 > row.ema200 },
    { label: "цена выше VWAP", group: "trend", test: (row) => row.vwap !== null && row.close > row.vwap },
    { label: "RSI 40-60", group: "momentum", test: (row) => row.rsi !== null && row.rsi >= 40 && row.rsi <= 60 },
    { label: "RSI ниже 30", group: "momentum", test: (row) => row.rsi !== null && row.rsi < 30 },
    { label: "RSI выше 70", group: "momentum", test: (row) => row.rsi !== null && row.rsi > 70 },
    { label: "MACD выше сигнала", group: "momentum", test: (row) => row.macd !== null && row.macdSignal !== null && row.macd > row.macdSignal },
    { label: "рост за 5 дней > 1%", group: "price", test: (row) => (row.priceChange5 ?? 0) > 1 },
    { label: "падение за 5 дней > 1%", group: "price", test: (row) => (row.priceChange5 ?? 0) < -1 },
    { label: "Doji", group: "candle", test: (row) => row.isDoji },
    { label: "Hammer", group: "candle", test: (row) => row.isHammer },
    { label: "Engulfing", group: "candle", test: (row) => row.isEngulfing },
    { label: "серия 3 зелёных", group: "candle", test: (row) => row.greenStreak >= 3 },
    { label: "серия 3 красных", group: "candle", test: (row) => row.redStreak >= 3 },
    { label: "ADX выше 20", group: "volatility", test: (row) => (row.adx ?? 0) > 20 },
    { label: "волатильность растёт", group: "volatility", test: (row) => (row.volatilityChange ?? 0) > 5 },
  ];
}

function mean(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}

function evaluatePattern(
  ticker: string,
  rows: FeatureRow[],
  condition: Condition,
  forwardDays: number,
): PatternResult | null {
  const usable = rows.slice(0, -forwardDays);
  const returns = usable.map((row, index) => ({
    row,
    value: ((rows[index + forwardDays].close / row.close) - 1) * 100,
  })).filter((item) => Number.isFinite(item.value) && condition.test(item.row));
  const split = Math.floor(rows.length * 0.7);
  const train = returns.filter((item) => rows.indexOf(item.row) < split);
  const test = returns.filter((item) => rows.indexOf(item.row) >= split);
  if (train.length < 12 || test.length < 5) return null;

  const trainWins = train.filter((item) => item.value > 0);
  const testWins = test.filter((item) => item.value > 0);
  const trainLosses = train.filter((item) => item.value < 0);
  const averageProfit = mean(trainWins.map((item) => item.value));
  const averageLoss = Math.abs(mean(trainLosses.map((item) => item.value)));
  const profitFactor = averageLoss === 0 ? 99 : (averageProfit * trainWins.length) / (averageLoss * trainLosses.length);
  const successRate = (trainWins.length / train.length) * 100;
  const testSuccessRate = (testWins.length / test.length) * 100;
  if (successRate < 55 || testSuccessRate < 50 || profitFactor < 1.15) return null;

  return {
    ticker,
    condition: condition.label,
    forwardDays,
    occurrences: returns.length,
    trainOccurrences: train.length,
    testOccurrences: test.length,
    successRate,
    testSuccessRate,
    averageProfit,
    averageLoss,
    profitFactor,
    maxProfit: Math.max(...train.map((item) => item.value)),
    maxLoss: Math.min(...train.map((item) => item.value)),
  };
}

function combineConditions(first: Condition, second: Condition): Condition {
  return {
    label: `${first.label} + ${second.label}`,
    group: `${first.group}:${second.group}`,
    test: (row) => first.test(row) && second.test(row),
  };
}

export async function runResearch(ticker: string, days = 760): Promise<ResearchResult> {
  const normalizedTicker = ticker.toUpperCase();
  const candles = await getCandles(normalizedTicker, days);
  if (candles.length < 120) {
    throw new Error(`Для ${normalizedTicker} получено только ${candles.length} свечей; нужно минимум 120`);
  }
  const features = calculateFeatures(candles);
  const base = conditions();
  const allConditions = [...base];
  for (let index = 0; index < base.length; index += 1) {
    for (let second = index + 1; second < base.length; second += 1) {
      if (base[index].group === base[second].group) continue;
      allConditions.push(combineConditions(base[index], base[second]));
    }
  }
  const patterns = allConditions
    .flatMap((condition) => [3, 5, 10].map((forwardDays) => evaluatePattern(normalizedTicker, features, condition, forwardDays)))
    .filter((pattern): pattern is PatternResult => pattern !== null)
    .sort((a, b) => b.testSuccessRate - a.testSuccessRate || b.profitFactor - a.profitFactor)
    .slice(0, 20);
  const result = {
    ticker: normalizedTicker,
    candles: candles.length,
    features,
    patterns,
    generatedAt: new Date().toISOString(),
  };
  researchCache.set(normalizedTicker, result);
  return result;
}

export function getCachedPatterns(ticker?: string): PatternResult[] {
  if (ticker) return researchCache.get(ticker.toUpperCase())?.patterns ?? [];
  return [...researchCache.values()].flatMap((result) => result.patterns)
    .sort((a, b) => b.testSuccessRate - a.testSuccessRate || b.profitFactor - a.profitFactor)
    .slice(0, 20);
}

export function latestFeatures(ticker: string): FeatureRow | null {
  const result = researchCache.get(ticker.toUpperCase());
  return result?.features.at(-1) ?? null;
}

function pearson(first: number[], second: number[]): number {
  const firstMean = mean(first);
  const secondMean = mean(second);
  const numerator = first.reduce((sum, value, index) => sum + (value - firstMean) * (second[index] - secondMean), 0);
  const firstDeviation = Math.sqrt(first.reduce((sum, value) => sum + (value - firstMean) ** 2, 0));
  const secondDeviation = Math.sqrt(second.reduce((sum, value) => sum + (value - secondMean) ** 2, 0));
  return firstDeviation === 0 || secondDeviation === 0 ? 0 : numerator / (firstDeviation * secondDeviation);
}

async function returnsByDate(ticker: string, days: number): Promise<Map<string, number>> {
  const candles = await getCandles(ticker, days);
  const result = new Map<string, number>();
  candles.forEach((candle, index) => {
    if (index > 0 && candles[index - 1].close !== 0) {
      result.set(candle.date, candle.close / candles[index - 1].close - 1);
    }
  });
  return result;
}

export async function analyzeCorrelations(tickers: string[], days = 260): Promise<CorrelationResult[]> {
  const series = await Promise.all(tickers.map(async (ticker) => [ticker, await returnsByDate(ticker, days)] as const));
  const base = series.find(([ticker]) => ticker === tickers[0])?.[1];
  if (!base) return [];
  return series.slice(1).flatMap(([ticker, values]) => {
    const commonDates = [...base.keys()].filter((date) => values.has(date));
    if (commonDates.length < 30) return [];
    return [{ ticker, correlation: pearson(commonDates.map((date) => base.get(date)!), commonDates.map((date) => values.get(date)!)), observations: commonDates.length }];
  }).sort((a, b) => Math.abs(b.correlation) - Math.abs(a.correlation));
}

export async function analyzeLeaders(tickers: string[], days = 260, maxLag = 4): Promise<LeaderResult[]> {
  const series = await Promise.all(tickers.map(async (ticker) => [ticker, await returnsByDate(ticker, days)] as const));
  const results: LeaderResult[] = [];
  for (const [leader, leaderValues] of series) {
    for (const [follower, followerValues] of series) {
      if (leader === follower) continue;
      const dates = [...leaderValues.keys()].filter((date) => followerValues.has(date));
      if (dates.length < 40) continue;
      let best: LeaderResult | null = null;
      for (let lag = 1; lag <= maxLag; lag += 1) {
        const leaderReturns = dates.slice(0, -lag).map((date) => leaderValues.get(date)!);
        const followerReturns = dates.slice(lag).map((date) => followerValues.get(date)!);
        const correlation = pearson(leaderReturns, followerReturns);
        if (!best || Math.abs(correlation) > Math.abs(best.correlation)) {
          best = { leader, follower, lagDays: lag, correlation };
        }
      }
      if (best && Math.abs(best.correlation) >= 0.45) results.push(best);
    }
  }
  return results.sort((a, b) => Math.abs(b.correlation) - Math.abs(a.correlation)).slice(0, 20);
}

export async function defaultResearchTickers(limit = 3): Promise<string[]> {
  const stocks: StockQuote[] = await getTopStocks(Math.max(limit, 3));
  return stocks.slice(0, limit).map((stock) => stock.ticker);
}