import { logger } from "../lib/logger";

const MOEX_BASE_URL = "https://iss.moex.com/iss";

type IssBlock = {
  columns: string[];
  data: unknown[][];
};

type IssResponse = Record<string, IssBlock | undefined>;

export type IndexQuote = {
  name: string;
  value: number;
  change: number;
  changePercent: number;
  high: number | null;
  low: number | null;
  tradeDate: string | null;
  updateTime: string | null;
};

export type StockQuote = {
  ticker: string;
  name: string;
  price: number;
  change: number;
  changePercent: number;
  volume: number | null;
  trades: number | null;
  updateTime: string | null;
};

export type Candle = {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

export type TopStock = StockQuote;

function rowToRecord(block: IssBlock | undefined): Record<string, unknown> | null {
  const row = block?.data[0];
  if (!block || !row) return null;

  return Object.fromEntries(
    block.columns.map((column, index) => [column, row[index]]),
  );
}

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function fetchIss(
  path: string,
  params: Record<string, string | number | undefined> = {},
): Promise<IssResponse> {
  const url = new URL(`${MOEX_BASE_URL}${path}`);
  url.searchParams.set("iss.meta", "off");

  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }

  const response = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "IMOEX-Telegram-Bot/1.0" },
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw new Error(`MOEX returned HTTP ${response.status}`);
  }

  return (await response.json()) as IssResponse;
}

export async function getIndexQuote(): Promise<IndexQuote> {
  const data = await fetchIss(
    "/engines/stock/markets/index/boards/SNDX/securities/IMOEX.json",
    { "iss.only": "marketdata" },
  );
  const row = rowToRecord(data.marketdata);
  if (!row) throw new Error("MOEX did not return IMOEX data");

  const value = asNumber(row.CURRENTVALUE) ?? asNumber(row.LASTVALUE);
  if (value === null) throw new Error("MOEX returned an empty IMOEX value");

  return {
    name: "Индекс МосБиржи",
    value,
    change: asNumber(row.LASTCHANGE) ?? 0,
    changePercent: asNumber(row.LASTCHANGEPRC) ?? 0,
    high: asNumber(row.HIGH),
    low: asNumber(row.LOW),
    tradeDate: asString(row.TRADEDATE),
    updateTime: asString(row.SYSTIME) ?? asString(row.TIME),
  };
}

export async function getStockQuote(ticker: string): Promise<StockQuote> {
  const normalizedTicker = ticker.toUpperCase();
  const data = await fetchIss(
    `/engines/stock/markets/shares/boards/TQBR/securities/${encodeURIComponent(normalizedTicker)}.json`,
    { "iss.only": "securities,marketdata" },
  );
  const security = rowToRecord(data.securities);
  const market = rowToRecord(data.marketdata);
  if (!security || !market) throw new Error(`Тикер ${normalizedTicker} не найден на TQBR`);

  const price = asNumber(market.LAST) ?? asNumber(market.MARKETPRICE);
  if (price === null) throw new Error(`Для ${normalizedTicker} сейчас нет цены`);

  return {
    ticker: normalizedTicker,
    name: asString(security.SHORTNAME) ?? normalizedTicker,
    price,
    change: asNumber(market.CHANGE) ?? 0,
    changePercent: asNumber(market.LASTTOPREVPRICE) ?? 0,
    volume: asNumber(market.VALTODAY),
    trades: asNumber(market.NUMTRADES),
    updateTime: asString(market.SYSTIME) ?? asString(market.TIME),
  };
}

export async function getTopStocks(limit = 10): Promise<TopStock[]> {
  const data = await fetchIss(
    "/engines/stock/markets/shares/boards/TQBR/securities.json",
    {
      "iss.only": "securities,marketdata",
      "securities.columns": "SECID,SHORTNAME",
      "marketdata.columns": "SECID,LAST,CHANGE,LASTTOPREVPRICE,VALTODAY,NUMTRADES,SYSTIME",
    },
  );

  const names = new Map<string, string>();
  for (const row of data.securities?.data ?? []) {
    const [ticker, name] = row;
    if (typeof ticker === "string") {
      names.set(ticker, typeof name === "string" ? name : ticker);
    }
  }

  const stocks = (data.marketdata?.data ?? []).flatMap((row) => {
    const [tickerValue, , lastValue, changeValue, changePercentValue, volumeValue, tradesValue, updateTimeValue] =
      row;
    if (typeof tickerValue !== "string") return [];

    const price = asNumber(lastValue);
    const volume = asNumber(volumeValue);
    if (price === null || volume === null || volume <= 0) return [];

    return [
      {
        ticker: tickerValue,
        name: names.get(tickerValue) ?? tickerValue,
        price,
        change: asNumber(changeValue) ?? 0,
        changePercent: asNumber(changePercentValue) ?? 0,
        volume,
        trades: asNumber(tradesValue),
        updateTime: asString(updateTimeValue),
      },
    ];
  });

  return stocks.sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0)).slice(0, limit);
}

export async function getCandles(ticker: string, days: number): Promise<Candle[]> {
  const normalizedTicker = ticker.toUpperCase();
  const isIndex = normalizedTicker === "IMOEX";
  const path = isIndex
    ? "/engines/stock/markets/index/boards/SNDX/securities/IMOEX/candles.json"
    : `/engines/stock/markets/shares/boards/TQBR/securities/${encodeURIComponent(normalizedTicker)}/candles.json`;

  const from = new Date(Date.now() - days * 3 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const candles: Candle[] = [];
  for (let start = 0; start < 5; start += 1) {
    const data = await fetchIss(path, {
      interval: 24,
      from,
      till: new Date().toISOString().slice(0, 10),
      start: start * 500,
    });
    const block = data.candles;
    if (!block || block.data.length === 0) break;
    for (const row of block.data) {
      const [openValue, closeValue, highValue, lowValue, , volumeValue, beginValue] = row;
      const open = asNumber(openValue);
      const close = asNumber(closeValue);
      const high = asNumber(highValue);
      const low = asNumber(lowValue);
      const volume = asNumber(volumeValue);
      if (
        typeof beginValue !== "string" ||
        open === null ||
        close === null ||
        high === null ||
        low === null ||
        volume === null
      ) {
        continue;
      }
      candles.push({ date: beginValue.slice(0, 10), open, high, low, close, volume });
    }
    if (block.data.length < 500) break;
  }

  if (candles.length === 0) {
    logger.info({ ticker: normalizedTicker }, "MOEX returned no candles");
  }
  return candles.slice(-days);
}