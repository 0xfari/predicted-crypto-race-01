# AGENT.md — Meridian Crypto Trend (predicted-crypto-race-01)

Instructions for the agent operating this entry during the race window.
The strategy and its parameters live in `README.md` and `node/bot.mjs`;
this file is only about running it safely.

## What runs where

- `main.ts` is the make.fun sandbox entrypoint. It runs offline with
  `env_secrets: false` and only copies `PREDICTED.json` to
  `/output/PREDICTED.json`. Never put a key in the repo.
- `node/bot.mjs` is the live bot. It runs on the entrant's own machine
  against `https://api.predicted.gg` with `CT_API_KEY` from the local
  environment. Node 22, ESM, zero dependencies.
- `node/bind.mjs` created `PREDICTED.json` by receipt (one resting limit
  order carrying the `mf1:<base32>` nonce). Do not re-run it during the
  race; it refuses to overwrite `PREDICTED.json` without `--force`, and
  `--force` during the window would break the binding. Leave it alone.

## Running a tick

One tick, placing real paper orders:

```sh
cd node
CT_API_KEY=... RACE_COMMIT8=b2245d0c ONCE=1 node bot.mjs
```

Continuous operation (60-second ticks; `TICK_SECONDS` overrides):

```sh
cd node
CT_API_KEY=... RACE_COMMIT8=b2245d0c node bot.mjs
```

Before trusting a change, dry-run first — same account reads, same signal
math, orders logged instead of placed:

```sh
CT_API_KEY=... ONCE=1 DRY_RUN=1 node bot.mjs
```

## Environment

| Variable | Meaning |
| --- | --- |
| `CT_API_KEY` | Required venue bearer key. Missing key exits with code 2. |
| `RACE_COMMIT8` | Tag prefix for `mf1.<commit8>.<n>` order ids. Default `b2245d0c`; must match the submitted commit. |
| `ONCE=1` | Single tick, then exit. Without it the bot loops. |
| `DRY_RUN=1` | Log planned orders, place nothing. |
| `FLATTEN=1` | Force every target to zero this run (full exit). |
| `TICK_SECONDS` | Loop period, default 60, minimum 10. |
| `PREDICTED_API_URL` / `CT_API_URL` | Venue base override, default `https://api.predicted.gg`. |

## Race clock (UTC)

- Gross cap is 12% of equity until **2026-12-23T00:00Z**, then 25%.
- Flattening starts automatically at **2026-12-23T11:35Z**: every target
  goes to zero and positions sell in full. Keep the bot running through
  the flatten so the book is flat before the 12:00Z deadline.
- To flatten early for any reason: `FLATTEN=1 ONCE=1 node bot.mjs`, then
  confirm with a dry tick that positions read zero.

## Reading the log

Each tick logs equity, cash, position and order counts, then one line per
held position and one per symbol with price, score, EMA gap, 4h/1h
returns, daily volatility and target weight, then each planned and placed
order with its `mf1.<commit8>.<n>` tag. A `volume_cap` line means the
venue rejected the size; the bot halves the quantity and retries under a
fresh tag, up to 14 times. Stop and trim lines name the symbol and the
distance from average cost that triggered them.

## Guardrails

- Keep the tagged share at or above 80%: never place race orders outside
  the bot, and never change `RACE_COMMIT8` mid-race.
- Crypto only. The bot trades BTC-USD, ETH-USD and SOL-USD with
  `asset_class: "crypto"`; do not add other asset classes.
- If a tick fails, read the error before retrying. The loop already
  survives transient failures; a manual `ONCE=1` re-run is safe because
  tag numbers continue from the venue's existing orders.
- A missing `CT_API_KEY` exits with code 2 before any network call; that
  is a configuration error, not a venue outage, so fix the environment
  instead of retrying.
- Verify syntax after any edit with `node --check node/bot.mjs` and
  `node --check node/bind.mjs`, then one `DRY_RUN=1 ONCE=1` tick, before
  letting the loop place orders again.
