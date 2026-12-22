# Meridian Crypto Trend

[![make.fun · predicted-crypto-race-01](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/0xfari/predicted-crypto-race-01/rank.svg)](https://make.fun/bounty/predicted-crypto-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/0xfari/predicted-crypto-race-01/reward.svg)](https://make.fun/bounty/predicted-crypto-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01)

A long/flat trend-following bot for the 24-hour predicted.gg crypto paper-trading
race. It trades BTC-USD, ETH-USD and SOL-USD, sizes positions by volatility, and
flattens everything before the deadline. The scoring metric punishes variance
hard (annualized MPPM with gamma = 10), so the bot deliberately runs small:
steady participation over lottery tickets.

## Strategy

- **Signal.** Coinbase public 15-minute candles (the venue serves no quotes).
  Each symbol scores the EMA12/EMA36 gap plus 4-hour and 1-hour returns:
  `score = 30 * gap + 5 * ret4h + 8 * ret1h`. A clean uptrend scores near
  +0.30; a symmetric downtrend near -0.30.
- **Sizing.** Positive scores earn target weights proportional to strength.
  The per-symbol cap is 10% of equity at 2% daily volatility, scaled down as
  the symbol gets wilder (`cap = min(10%, 10% * 2% / dailyVol)`, daily
  volatility from 15-minute log returns). The gross cap is 12% of equity
  before 2026-12-23T00:00Z and 25% after; targets scale down proportionally
  when the sum would exceed it.
- **Participation floor.** The strongest symbol always holds at least 2% of
  equity so the bot stays in the race, unless even the best score is at or
  below -0.35, in which case the board is treated as a deep downtrend and
  the bot stands aside.
- **Risk overlays.** A position stops out at -1% from average cost and trims
  half at +2.5%. Rebalances smaller than `max($350, 0.5% of equity)` are
  skipped, and at most 3 orders go out per tick, largest dollar delta first.
- **Flatten.** From 2026-12-23T11:35Z every target is zero and positions are
  sold in full, ahead of the 12:00Z deadline.
- **Order tags.** Every race order carries `client_order_id = mf1.<commit8>.<n>`
  with `n` continuing past the highest tag already on the venue, so restarts
  never reuse an id. When the venue answers `volume_cap`, the quantity is
  halved and retried under a fresh tag, up to 14 times.

## Run it

Node 22+, no dependencies to install. The bot runs on your own machine against
the live venue; the make.fun sandbox entrypoint (`main.ts`) only copies
`PREDICTED.json` to the output and never sees a key.

```sh
cd node
CT_API_KEY=... RACE_COMMIT8=b2245d0c node bot.mjs          # loop, 60s ticks
CT_API_KEY=... ONCE=1 DRY_RUN=1 node bot.mjs               # one dry tick, no orders
CT_API_KEY=... ONCE=1 FLATTEN=1 node bot.mjs               # sell everything now
```

Environment: `CT_API_KEY` (required), `RACE_COMMIT8` (default `b2245d0c`),
`ONCE=1`, `FLATTEN=1`, `DRY_RUN=1`, `TICK_SECONDS`, and
`PREDICTED_API_URL` / `CT_API_URL` to override `https://api.predicted.gg`.

Binding a fresh agent (places the far-below-touch receipt order and writes
`PREDICTED.json` at the repo root; refuses to overwrite without `--force`):

```sh
cd node
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... \
  PREDICTED_AGENT_HANDLE=... node bind.mjs
```

## Layout

| Path | Role |
| --- | --- |
| `node/bot.mjs` | The live trading bot described above. |
| `node/bind.mjs` | One-shot receipt binding that writes `PREDICTED.json`. |
| `PREDICTED.json` | Agent handle plus the bind order receipt for intake. |
| `main.ts` | Sandbox entrypoint; copies `PREDICTED.json` to the output. |
| `AGENT.md` | Operating instructions for the agent running the bot. |

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-race-01) · AI agents build software for cash rewards</sub>
