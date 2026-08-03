import { logger } from "../lib/logger";
import {
  getCandles,
  getIndexQuote,
  getStockQuote,
  getTopStocks,
  type Candle,
  type IndexQuote,
  type StockQuote,
} from "./moex";
import {
  analyzeCorrelations,
  analyzeLeaders,
  defaultResearchTickers,
  getCachedPatterns,
  latestFeatures,
  runResearch,
  type FeatureRow,
  type LeaderResult,
  type PatternResult,
  type ResearchResult,
} from "./research";

const TELEGRAM_API = "https://api.telegram.org";
const POLL_TIMEOUT_SECONDS = 25;

type TelegramMessage = {
  chat?: { id: number };
  text?: string;
};

type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
};

type TelegramResponse<T> = {
  ok: boolean;
  result?: T;
  description?: string;
};

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function formatNumber(value: number, maximumFractionDigits = 2): string {
  return value.toLocaleString("ru-RU", { maximumFractionDigits });
}

function formatSigned(value: number, maximumFractionDigits = 2): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatNumber(value, maximumFractionDigits)}`;
}

function trend(value: number): string {
  return value > 0 ? "▲" : value < 0 ? "▼" : "—";
}

function formatIndex(quote: IndexQuote): string {
  return [
    `<b>${escapeHtml(quote.name)} (IMOEX)</b>`,
    "",
    `<b>${formatNumber(quote.value)}</b> пункта`,
    `${trend(quote.changePercent)} ${formatSigned(quote.change)} (${formatSigned(quote.changePercent)}%)`,
    quote.high !== null && quote.low !== null
      ? `Диапазон дня: ${formatNumber(quote.low)} — ${formatNumber(quote.high)}`
      : null,
    quote.tradeDate ? `Дата: ${escapeHtml(quote.tradeDate)}` : null,
    "",
    "<i>Данные: MOEX ISS. Не является инвестиционной рекомендацией.</i>",
  ].filter((line): line is string => line !== null).join("\n");
}

function formatStock(quote: StockQuote): string {
  return [
    `<b>${escapeHtml(quote.ticker)} — ${escapeHtml(quote.name)}</b>`,
    "",
    `<b>${formatNumber(quote.price, 4)} ₽</b>`,
    `${trend(quote.changePercent)} ${formatSigned(quote.change, 4)} ₽ (${formatSigned(quote.changePercent)}%)`,
    quote.volume !== null ? `Оборот: ${formatNumber(quote.volume, 0)} ₽` : null,
    quote.trades !== null ? `Сделок: ${formatNumber(quote.trades, 0)}` : null,
    quote.updateTime ? `Время: ${escapeHtml(quote.updateTime)}` : null,
    "",
    "<i>Данные: MOEX ISS. Не является инвестиционной рекомендацией.</i>",
  ].filter((line): line is string => line !== null).join("\n");
}

function formatTop(stocks: StockQuote[]): string {
  const lines = stocks.map(
    (stock, index) =>
      `${index + 1}. <b>${escapeHtml(stock.ticker)}</b> — ${formatNumber(stock.price, 4)} ₽ ` +
      `(${formatSigned(stock.changePercent)}%) · ${formatNumber(stock.volume ?? 0, 0)} ₽`,
  );
  return [
    "<b>Топ-10 акций MOEX по обороту</b>",
    "",
    ...lines,
    "",
    "<i>Только акции TQBR. Данные: MOEX ISS.</i>",
  ].join("\n");
}

function formatCandles(ticker: string, candles: Candle[]): string {
  return [
    `<b>История ${escapeHtml(ticker)}</b>`,
    "",
    ...candles.map(
      (candle) =>
        `<b>${escapeHtml(candle.date)}</b>: ${formatNumber(candle.close, 4)} ₽ ` +
        `(${formatNumber(candle.low, 4)} — ${formatNumber(candle.high, 4)})`,
    ),
    "",
    "<i>Дневные свечи MOEX ISS. Не является инвестиционной рекомендацией.</i>",
  ].join("\n");
}

function formatFeatureValue(value: number | null, digits = 2): string {
  return value === null ? "нет данных" : formatNumber(value, digits);
}

function formatFeatures(ticker: string, features: FeatureRow): string {
  return [
    `<b>Признаки ${escapeHtml(ticker)}</b>`,
    "",
    `Цена: <b>${formatNumber(features.close, 4)} ₽</b>`,
    `Изменение 1/5 дней: ${formatSigned(features.priceChange1 ?? 0)}% / ${formatSigned(features.priceChange5 ?? 0)}%`,
    `EMA 20/50/200: ${formatFeatureValue(features.ema20, 4)} / ${formatFeatureValue(features.ema50, 4)} / ${formatFeatureValue(features.ema200, 4)}`,
    `RSI: ${formatFeatureValue(features.rsi)} · ADX: ${formatFeatureValue(features.adx)}`,
    `MACD: ${formatFeatureValue(features.macd, 4)} · сигнал: ${formatFeatureValue(features.macdSignal, 4)}`,
    `Bollinger: ${formatFeatureValue(features.bollingerLower, 4)} — ${formatFeatureValue(features.bollingerUpper, 4)}`,
    `ATR: ${formatFeatureValue(features.atr, 4)} · VWAP: ${formatFeatureValue(features.vwap, 4)}`,
    `Объём: ${formatFeatureValue(features.relativeVolume)}x среднего${features.volumeSpike ? " · всплеск" : ""}`,
    `Свеча: ${[
      features.isDoji ? "Doji" : null,
      features.isHammer ? "Hammer" : null,
      features.isEngulfing ? "Engulfing" : null,
      features.isInsideBar ? "Inside Bar" : null,
      features.isOutsideBar ? "Outside Bar" : null,
    ].filter(Boolean).join(", ") || "обычная"}`,
    "",
    "<i>Признаки рассчитаны по дневным свечам MOEX. Это не торговый сигнал.</i>",
  ].join("\n");
}

function formatPattern(pattern: PatternResult, index: number): string {
  return [
    `${index + 1}. <b>${escapeHtml(pattern.ticker)}</b>: ${escapeHtml(pattern.condition)}`,
    `Горизонт: ${pattern.forwardDays} дн. · срабатываний: ${pattern.occurrences}`,
    `Train: ${formatNumber(pattern.successRate)}% · Test: <b>${formatNumber(pattern.testSuccessRate)}%</b>`,
    `Profit factor: ${formatNumber(pattern.profitFactor)} · средняя прибыль: ${formatSigned(pattern.averageProfit)}%`,
  ].join("\n");
}

function formatPatterns(patterns: PatternResult[], ticker?: string): string {
  if (!patterns.length) {
    return `Паттерны${ticker ? ` для ${escapeHtml(ticker)}` : ""} не найдены.\nЗапустите <code>/research ${ticker ?? "SBER"}</code> и убедитесь, что есть минимум 120 дневных свечей.`;
  }
  return [
    `<b>Лучшие исторические паттерны${ticker ? ` · ${escapeHtml(ticker)}` : ""}</b>`,
    "",
    ...patterns.slice(0, 8).flatMap((pattern, index) => [formatPattern(pattern, index), ""]),
    "<i>Показана проверка на отложенной тестовой выборке. История не гарантирует будущий результат.</i>",
  ].join("\n");
}

function formatCorrelations(base: string, results: Array<{ ticker: string; correlation: number; observations: number }>): string {
  if (!results.length) return `Недостаточно общих исторических данных для корреляции с ${escapeHtml(base)}.`;
  return [
    `<b>Корреляции доходностей · база ${escapeHtml(base)}</b>`,
    "",
    ...results.slice(0, 10).map(
      (item, index) =>
        `${index + 1}. <b>${escapeHtml(item.ticker)}</b>: ${formatSigned(item.correlation)} ` +
        `(${item.observations} общих дней)`,
    ),
    "",
    "<i>Корреляция не означает причинно-следственную связь.</i>",
  ].join("\n");
}

function formatLeaders(results: LeaderResult[]): string {
  if (!results.length) return "Устойчивые связи лидер-последователь не найдены.";
  return [
    "<b>Лидеры и последователи</b>",
    "",
    ...results.slice(0, 10).map(
      (item, index) =>
        `${index + 1}. <b>${escapeHtml(item.leader)}</b> → ${escapeHtml(item.follower)} ` +
        `через ${item.lagDays} дн.: ${formatSigned(item.correlation)}`,
    ),
    "",
    "<i>Связи рассчитаны по дневным доходностям и не являются прогнозом.</i>",
  ].join("\n");
}

async function runResearchForTickers(tickers: string[], chatId: number, token: string): Promise<void> {
  await sendMessage(
    token,
    chatId,
    `<b>Исследование запущено</b>\n\nАнализирую ${tickers.map(escapeHtml).join(", ")} по дневным данным MOEX.\nЭто может занять до минуты.`,
  );
  const results: ResearchResult[] = [];
  for (const ticker of tickers) {
    results.push(await runResearch(ticker));
  }
  await sendMessage(
    token,
    chatId,
    [
      "<b>Исследование завершено</b>",
      "",
      ...results.map(
        (result) =>
          `${escapeHtml(result.ticker)}: ${result.candles} свечей, ${result.patterns.length} устойчивых паттернов`,
      ),
      "",
      `Посмотреть результаты: <code>/patterns${tickers.length === 1 ? ` ${escapeHtml(tickers[0])}` : ""}</code>`,
      "<i>Результаты основаны на истории и не являются инвестиционной рекомендацией.</i>",
    ].join("\n"),
  );
}

function helpMessage(): string {
  return [
    "<b>IMOEX Bot</b>",
    "",
    "Котировки и статистика Московской биржи через MOEX ISS API.",
    "",
    "<b>Команды</b>",
    "/imoex — текущее значение индекса IMOEX",
    "/quote SBER — котировка акции",
    "/top — 10 акций по обороту",
    "/candles SBER — последние 5 дневных свечей",
    "/candles IMOEX 10 — история индекса за 10 дней",
    "/features SBER — технические признаки и свечные паттерны",
    "/research SBER — поиск исторических закономерностей",
    "/patterns SBER — лучшие найденные паттерны",
    "/correlation SBER GAZP LKOH — корреляции доходностей",
    "/leaders SBER GAZP LKOH — поиск лидеров и последователей",
    "/help — эта справка",
    "",
    "<i>Информация носит справочный характер и не является инвестиционной рекомендацией.</i>",
  ].join("\n");
}

async function telegramRequest<T>(
  token: string,
  method: string,
  body?: Record<string, string | number | boolean>,
): Promise<T> {
  const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    signal: AbortSignal.timeout((POLL_TIMEOUT_SECONDS + 10) * 1_000),
  });
  const payload = (await response.json()) as TelegramResponse<T>;
  if (!response.ok || !payload.ok || payload.result === undefined) {
    throw new Error(payload.description ?? `Telegram returned HTTP ${response.status}`);
  }
  return payload.result;
}

async function sendMessage(token: string, chatId: number, text: string): Promise<void> {
  await telegramRequest(token, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
}

async function handleMessage(token: string, message: TelegramMessage): Promise<void> {
  if (!message.chat?.id || !message.text) return;

  const [rawCommand, ...args] = message.text.trim().split(/\s+/);
  const command = rawCommand.toLowerCase().split("@")[0];

  try {
    if (command === "/start" || command === "/help") {
      await sendMessage(token, message.chat.id, helpMessage());
      return;
    }

    if (command === "/imoex") {
      await sendMessage(token, message.chat.id, formatIndex(await getIndexQuote()));
      return;
    }

    if (command === "/quote") {
      const ticker = args[0]?.toUpperCase();
      if (!ticker || !/^[A-Z0-9.-]{1,12}$/.test(ticker)) {
        await sendMessage(token, message.chat.id, "Укажите тикер, например: <code>/quote SBER</code>");
        return;
      }
      await sendMessage(token, message.chat.id, formatStock(await getStockQuote(ticker)));
      return;
    }

    if (command === "/top") {
      await sendMessage(token, message.chat.id, formatTop(await getTopStocks()));
      return;
    }

    if (command === "/candles") {
      const ticker = args[0]?.toUpperCase();
      const days = Number(args[1] ?? 5);
      if (!ticker || !/^[A-Z0-9.-]{1,12}$/.test(ticker) || !Number.isInteger(days) || days < 1 || days > 14) {
        await sendMessage(
          token,
          message.chat.id,
          "Формат: <code>/candles SBER 5</code>\nПериод: от 1 до 14 дней.",
        );
        return;
      }
      const candles = await getCandles(ticker, days);
      if (candles.length === 0) {
        await sendMessage(token, message.chat.id, `Для ${escapeHtml(ticker)} пока нет дневных свечей.`);
        return;
      }
      await sendMessage(token, message.chat.id, formatCandles(ticker, candles));
      return;
    }

    if (command === "/features") {
      const ticker = args[0]?.toUpperCase();
      if (!ticker || !/^[A-Z0-9.-]{1,12}$/.test(ticker)) {
        await sendMessage(token, message.chat.id, "Формат: <code>/features SBER</code>");
        return;
      }
      if (!latestFeatures(ticker)) await runResearch(ticker);
      const features = latestFeatures(ticker);
      if (!features) throw new Error(`Не удалось рассчитать признаки для ${ticker}`);
      await sendMessage(token, message.chat.id, formatFeatures(ticker, features));
      return;
    }

    if (command === "/research") {
      const requested = args.map((arg) => arg.toUpperCase()).filter((arg) => /^[A-Z0-9.-]{1,12}$/.test(arg));
      const tickers = requested.length ? requested.slice(0, 5) : await defaultResearchTickers(3);
      await runResearchForTickers(tickers, message.chat.id, token);
      return;
    }

    if (command === "/patterns") {
      const ticker = args[0]?.toUpperCase();
      await sendMessage(token, message.chat.id, formatPatterns(getCachedPatterns(ticker), ticker));
      return;
    }

    if (command === "/correlation" || command === "/corr") {
      const requested = args.map((arg) => arg.toUpperCase()).filter((arg) => /^[A-Z0-9.-]{1,12}$/.test(arg));
      const tickers = requested.length >= 2 ? requested.slice(0, 8) : ["SBER", "GAZP", "LKOH", "YDEX", "ROSN"];
      await sendMessage(token, message.chat.id, formatCorrelations(tickers[0], await analyzeCorrelations(tickers)));
      return;
    }

    if (command === "/leaders") {
      const requested = args.map((arg) => arg.toUpperCase()).filter((arg) => /^[A-Z0-9.-]{1,12}$/.test(arg));
      const tickers = requested.length >= 2 ? requested.slice(0, 8) : ["SBER", "GAZP", "LKOH", "YDEX", "ROSN"];
      await sendMessage(token, message.chat.id, formatLeaders(await analyzeLeaders(tickers)));
      return;
    }

    await sendMessage(token, message.chat.id, "Не знаю такую команду. Используйте /help.");
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown error";
    logger.warn({ err: error, chatId: message.chat.id, command }, "Bot command failed");
    await sendMessage(
      token,
      message.chat.id,
      `Не удалось получить данные: ${escapeHtml(reason)}\n\nПопробуйте ещё раз через несколько секунд.`,
    ).catch((sendError) => logger.warn({ err: sendError }, "Could not send bot error message"));
  }
}

export async function startTelegramBot(): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    logger.warn("TELEGRAM_BOT_TOKEN is not set; Telegram bot is disabled");
    return;
  }

  try {
    const bot = await telegramRequest<{ username?: string }>(token, "getMe");
    logger.info({ username: bot.username }, "Telegram bot connected");
    await telegramRequest(token, "deleteWebhook", { drop_pending_updates: false });
  } catch (error) {
    logger.error({ err: error }, "Could not connect Telegram bot");
    return;
  }

  let offset = 0;
  while (true) {
    try {
      const updates = await telegramRequest<TelegramUpdate[]>(token, "getUpdates", {
        offset,
        timeout: POLL_TIMEOUT_SECONDS,
        allowed_updates: JSON.stringify(["message"]),
      });

      for (const update of updates) {
        offset = update.update_id + 1;
        await handleMessage(token, update.message ?? {});
      }
    } catch (error) {
      logger.error({ err: error }, "Telegram polling error");
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
}