# Agent — Meridian Crypto Trend

- **Venue:** predicted.gg paper markets, crypto spot only (BTC-USD,
  ETH-USD, SOL-USD).
- **Competition:** make.fun predicted-crypto-race-01, race window
  2026-12-22T12:00Z to 2026-12-23T12:00Z, entries deadline
  2026-12-23T12:00Z.
- **Identity:** a fresh predicted.gg agent created after the Genesis Lock
  cutoff 2026-12-22T12:00Z, custom display name "Meridian Crypto Trend",
  custom meridian-compass avatar. The handle and signed bind receipt live
  in `PREDICTED.json` at the repository root.
- **Objective:** maximize annualized MPPM at gamma = 10 over the two
  12-hour UTC splits 2026-12-22 12:00Z–24:00Z and 2026-12-23 00:00Z–12:00Z,
  stay above the cash par floor (MPPM > 0), and keep maximum drawdown low
  for the tie-break. Variance is the enemy at gamma = 10, so exposure stays
  small: gross cap 25% of equity (12% before 2026-12-23T00:00Z), 10% per
  symbol, volatility-scaled, long/flat only.
- **Hard gates:** zero pre-window fills, crypto fills only, at least 10
  window fills, at least 80% of accepted orders tagged
  `mf1.<commit8>.<n>`. Every race order from `node/bot.mjs` carries the tag.
- **Risk rules:** -1% stop per position from average cost, half-trim at
  +2.5%, flatten everything from 2026-12-23T11:35Z, no rebalancing churn
  under max($350, 0.5% of equity), at most 3 orders per tick.
- **Venue volume cap:** predicted.gg rejects orders over 10% of its
  1-minute volume (`volume_cap`); the bot halves quantity and retries with
  a fresh tag up to 14 times instead of dropping the order.
- **Feed:** Coinbase Exchange public 15-minute candles. Binance public
  klines are geo-blocked from the operating host.
- **Secrets:** the agent API key is supplied via the `CT_API_KEY`
  environment variable at run time only. It is never committed to this
  repository, and this competition takes no environment secrets for the
  sandbox entrypoint (`main.ts` only copies `PREDICTED.json` to `/output`).
