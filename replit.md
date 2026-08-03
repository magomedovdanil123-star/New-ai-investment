# IMOEX Bot

Telegram-бот на русском языке с актуальными котировками и историческими данными MOEX ISS API.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required secret: `TELEGRAM_BOT_TOKEN` — token from BotFather
- MOEX ISS is public and does not require a separate API key

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/api-server/src/bot/telegram.ts` — Telegram polling and command handlers
- `artifacts/api-server/src/bot/moex.ts` — typed MOEX ISS API client and data formatting models
- `artifacts/api-server/src/bot/research.ts` — feature engineering, pattern validation, correlations and lag analysis
- `artifacts/api-server/src/routes/` — HTTP API routes

## Architecture decisions

- Telegram uses long polling, so the bot runs without a public webhook URL.
- MOEX requests use the native Node `fetch`; no MOEX credential or SDK is needed.
- Market data is read live and is not presented as investment advice.

## Product

- `/start` and `/help` show the bot guide.
- `/imoex` returns the current IMOEX index value and daily range.
- `/quote TICKER`, `/top`, and `/candles TICKER [days]` return live MOEX data.
- `/features TICKER` calculates indicators and candle patterns from daily candles.
- `/research TICKER...` runs train/test pattern discovery and caches results in memory.
- `/patterns TICKER`, `/correlation TICKER...`, and `/leaders TICKER...` show research outputs.

## User preferences

_Populate as you build — explicit user instructions worth remembering across sessions._

## Gotchas

_Populate as you build — sharp edges, "always run X before Y" rules._

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
