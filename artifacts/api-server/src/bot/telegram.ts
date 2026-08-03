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