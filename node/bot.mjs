// Meridian Crypto Trend — live paper-trading bot for predicted-crypto-race-01.
//
// Venue: predicted.gg paper trading (https://api.predicted.gg). The venue
// serves no market quotes, so signals come from Coinbase public 15-minute
// candles and account state comes from the venue itself.
//
// Strategy in one paragraph: long/flat trend following on BTC-USD, ETH-USD
// and SOL-USD. Each symbol gets a score from the EMA12/EMA36 gap plus 4h and
// 1h returns. Positive scores earn target weights, capped per symbol by a
// volatility-scaled 10% and in aggregate by a gross cap that steps up from
// 12% to 25% of equity halfway through the race. The strongest symbol always
// carries at least a 2% participation floor unless the whole board is in a
// deep downtrend. Positions stop out at -1% from average cost, trim half at
// +2.5%, and everything flattens before the deadline.
//
// Environment:
//   CT_API_KEY    required, venue bearer key (exit 2 when missing)
//   RACE_COMMIT8  commit tag for order ids, default b2245d0c
//   ONCE=1        run a single tick and exit
//   FLATTEN=1     force every target to zero this run
//   DRY_RUN=1     compute and log orders without placing them
//   PREDICTED_API_URL / CT_API_URL  venue base override
//   TICK_SECONDS  loop period when ONCE is unset, default 60
//
// Node 22, ESM, zero third-party dependencies.

const API_BASE = (
  process.env.PREDICTED_API_URL ||
  process.env.CT_API_URL ||
  "https://api.predicted.gg"
).replace(/\/+$/, "");
const API_KEY = process.env.CT_API_KEY || "";
const COMMIT8 = (process.env.RACE_COMMIT8 || "b2245d0c").toLowerCase();
const ONCE = process.env.ONCE === "1";
const FORCE_FLATTEN = process.env.FLATTEN === "1";
const DRY_RUN = process.env.DRY_RUN === "1";
const TICK_MS = Math.max(10, Number(process.env.TICK_SECONDS || 60)) * 1000;

const SYMBOLS = ["BTC-USD", "ETH-USD", "SOL-USD"];
const GROSS_STEP_AT = Date.parse("2026-12-23T00:00:00Z");
const FLATTEN_AT = Date.parse("2026-12-23T11:35:00Z");
const GROSS_BEFORE = 0.12;
const GROSS_AFTER = 0.25;
const SYMBOL_CAP = 0.10;
const PARTICIPATION_FLOOR = 0.02;
const FLOOR_SCORE_MIN = -0.35;
const STOP_PCT = -0.01;
const TRIM_PCT = 0.025;
const MAX_ORDERS_PER_TICK = 3;
const VOLUME_CAP_RETRIES = 14;

if (!API_KEY) {
  console.error("CT_API_KEY is required");
  process.exit(2);
}

const stamp = () => new Date().toISOString();
const log = (...args) => console.log(`[${stamp()}]`, ...args);
const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const money = (v) => `$${v.toFixed(2)}`;
const pct = (v) => `${(v * 100).toFixed(2)}%`;

// ---------------------------------------------------------------- venue API

async function venue(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method || "GET",
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      // The venue sits behind a bot filter that rejects bare fetch agents.
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
    // A hung venue call must not stall the loop past the flatten window.
    signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const detail =
      (data && (data.error || data.message || data.code || data.raw)) || text;
    const err = new Error(`venue ${options.method || "GET"} ${path} -> ${res.status}: ${detail}`);
    err.status = res.status;
    err.body = data;
    err.bodyText = text;
    throw err;
  }
  return data;
}

const getAccount = () => venue("/v1/account");
const getPositions = async () => (await venue("/v1/positions")).items || [];
const getOrders = async () => (await venue("/v1/orders?limit=200")).items || [];

// Next order tag counter: one past the highest mf1.<commit8>.<n> the venue
// already holds, so restarts never reuse a client_order_id.
function nextTagNumber(orders) {
  const prefix = `mf1.${COMMIT8}.`;
  let max = 0;
  for (const order of orders) {
    const id = String(order.client_order_id || "");
    if (!id.startsWith(prefix)) continue;
    const n = Number(id.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max + 1;
}

function formatQty(qty) {
  // Eight decimals is plenty for BTC/ETH/SOL paper fills; trim trailing zeros
  // so the venue sees a clean decimal string.
  return qty.toFixed(8).replace(/\.?0+$/, "") || "0";
}

function isVolumeCap(err) {
  const haystack = `${err.message} ${err.bodyText || ""}`.toLowerCase();
  return haystack.includes("volume_cap") || haystack.includes("volume cap");
}

// Place one market order. The venue caps order size against recent volume;
// when it answers volume_cap we halve the quantity, mint a fresh tag and try
// again, up to VOLUME_CAP_RETRIES times.
async function placeOrder({ symbol, side, qty, tagState }) {
  let attemptQty = qty;
  for (let attempt = 0; attempt <= VOLUME_CAP_RETRIES; attempt++) {
    const clientOrderId = `mf1.${COMMIT8}.${tagState.next++}`;
    const body = {
      symbol,
      asset_class: "crypto",
      side,
      type: "market",
      qty: formatQty(attemptQty),
      time_in_force: "gtc",
      client_order_id: clientOrderId,
    };
    if (DRY_RUN) {
      log(`DRY_RUN would place ${side} ${body.qty} ${symbol} tag=${clientOrderId}`);
      return { dry_run: true, client_order_id: clientOrderId, qty: body.qty };
    }
    try {
      const placed = await venue("/v1/orders", { method: "POST", body });
      log(
        `order placed ${side} ${body.qty} ${symbol} tag=${clientOrderId}` +
          ` id=${placed.id || "?"} status=${placed.status || "?"}`,
      );
      return placed;
    } catch (err) {
      if (isVolumeCap(err) && attempt < VOLUME_CAP_RETRIES) {
        attemptQty /= 2;
        log(
          `volume_cap on ${symbol} ${side}; halving qty to ${formatQty(attemptQty)}` +
            ` (retry ${attempt + 1}/${VOLUME_CAP_RETRIES})`,
        );
        continue;
      }
      throw err;
    }
  }
  throw new Error(`volume_cap retries exhausted for ${symbol}`);
}

// ------------------------------------------------------------- market signal

// Coinbase public candles: [time, low, high, open, close, volume], newest
// first. We ask for roughly three days of 15-minute bars so EMA36 is warm
// and the 4h return has sixteen bars behind it.
async function fetchCandles(symbol) {
  const end = new Date();
  const start = new Date(end.getTime() - 3 * 24 * 3600 * 1000);
  const url =
    `https://api.exchange.coinbase.com/products/${symbol}/candles` +
    `?granularity=900&start=${start.toISOString()}&end=${end.toISOString()}`;
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "meridian-crypto-trend/1.0" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`coinbase candles ${symbol} -> ${res.status}`);
  const rows = await res.json();
  const closes = rows
    .map((row) => ({ t: row[0], close: num(row[4]) }))
    .filter((bar) => bar.close > 0)
    .sort((a, b) => a.t - b.t)
    .map((bar) => bar.close);
  if (closes.length < 40) throw new Error(`coinbase candles ${symbol}: only ${closes.length} bars`);
  return closes;
}

function emaSeries(values, period) {
  const k = 2 / (period + 1);
  const out = [];
  let current = values[0];
  for (const value of values) {
    current = value * k + current * (1 - k);
    out.push(current);
  }
  return out;
}

// Daily volatility from 15-minute log returns: stdev scaled by sqrt(96).
function dailyVolatility(closes) {
  const returns = [];
  for (let i = 1; i < closes.length; i++) {
    returns.push(Math.log(closes[i] / closes[i - 1]));
  }
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance =
    returns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / Math.max(1, returns.length - 1);
  return Math.sqrt(variance) * Math.sqrt(96);
}

function scoreSymbol(closes) {
  const px = closes[closes.length - 1];
  const ema12 = emaSeries(closes, 12).at(-1);
  const ema36 = emaSeries(closes, 36).at(-1);
  const gap = (ema12 - ema36) / ema36;
  const ret4h = px / closes[closes.length - 1 - 16] - 1;
  const ret1h = px / closes[closes.length - 1 - 4] - 1;
  // Weights chosen so a clean uptrend (0.5% EMA gap, +2% over 4h, +0.5% over
  // 1h) scores near +0.30, and a symmetric downtrend near -0.30.
  const score = 30 * gap + 5 * ret4h + 8 * ret1h;
  return { px, ema12, ema36, gap, ret4h, ret1h, score, dailyVol: dailyVolatility(closes) };
}

// Per-symbol cap: 10% of equity at 2% daily volatility, scaled down as the
// symbol gets wilder, never above the plain 10% cap.
function symbolCap(dailyVol) {
  if (!(dailyVol > 0)) return SYMBOL_CAP;
  return Math.min(SYMBOL_CAP, SYMBOL_CAP * (0.02 / dailyVol));
}

// -------------------------------------------------------------------- tick

async function tick() {
  const now = Date.now();
  const flattening = FORCE_FLATTEN || now >= FLATTEN_AT;
  const grossCap = now < GROSS_STEP_AT ? GROSS_BEFORE : GROSS_AFTER;

  const [account, positions, orders] = await Promise.all([
    getAccount(),
    getPositions(),
    getOrders(),
  ]);
  const equity = num(account.equity, num(account.cash));
  const cash = num(account.cash);
  if (!(equity > 0)) throw new Error(`non-positive equity from venue: ${account.equity}`);
  const held = new Map(positions.map((p) => [p.symbol, p]));

  log(
    `tick equity=${money(equity)} cash=${money(cash)} positions=${positions.length}` +
      ` orders=${orders.length} grossCap=${pct(grossCap)} flatten=${flattening} dry=${DRY_RUN}`,
  );
  for (const p of positions) {
    log(
      `  held ${p.symbol} qty=${p.qty} avg=${p.avg_cost} mark=${p.mark_price}` +
        ` value=${money(num(p.market_value))} upl=${money(num(p.unrealized_pnl))}`,
    );
  }

  const signals = new Map();
  for (const symbol of SYMBOLS) {
    signals.set(symbol, scoreSymbol(await fetchCandles(symbol)));
  }

  // Raw targets from positive scores only: long/flat, never short.
  const targets = new Map();
  for (const symbol of SYMBOLS) {
    const s = signals.get(symbol);
    const cap = symbolCap(s.dailyVol);
    const strength = clamp(s.score / 0.3, 0, 1);
    targets.set(symbol, flattening ? 0 : cap * strength);
  }

  // Participation floor: the strongest symbol keeps at least 2% so the bot
  // stays in the race, unless even the best score is deeply negative.
  if (!flattening) {
    const strongest = SYMBOLS.reduce((a, b) =>
      signals.get(a).score >= signals.get(b).score ? a : b,
    );
    if (signals.get(strongest).score > FLOOR_SCORE_MIN) {
      const cap = symbolCap(signals.get(strongest).dailyVol);
      targets.set(strongest, Math.max(targets.get(strongest), Math.min(PARTICIPATION_FLOOR, cap)));
    }
  }

  // Gross cap: scale every target down proportionally when over budget.
  const gross = [...targets.values()].reduce((a, b) => a + b, 0);
  if (gross > grossCap && gross > 0) {
    const scale = grossCap / gross;
    for (const symbol of SYMBOLS) targets.set(symbol, targets.get(symbol) * scale);
  }

  // Risk overlays against live positions: hard stop, profit trim, flatten.
  const fullExit = new Set();
  for (const symbol of SYMBOLS) {
    const position = held.get(symbol);
    if (!position) continue;
    const s = signals.get(symbol);
    const avgCost = num(position.avg_cost);
    const currentWeight = equity > 0 ? num(position.market_value) / equity : 0;
    if (flattening) {
      targets.set(symbol, 0);
      fullExit.add(symbol);
    } else if (avgCost > 0 && s.px <= avgCost * (1 + STOP_PCT)) {
      log(`  stop ${symbol}: px=${s.px} avg=${avgCost} (${pct(s.px / avgCost - 1)})`);
      targets.set(symbol, 0);
      fullExit.add(symbol);
    } else if (avgCost > 0 && s.px >= avgCost * (1 + TRIM_PCT)) {
      const trimmed = currentWeight / 2;
      if (targets.get(symbol) > trimmed) {
        log(`  trim ${symbol}: px=${s.px} avg=${avgCost} (${pct(s.px / avgCost - 1)}), target halved`);
        targets.set(symbol, trimmed);
      }
    }
  }

  for (const symbol of SYMBOLS) {
    const s = signals.get(symbol);
    log(
      `  ${symbol} px=${s.px} score=${s.score.toFixed(3)} gap=${pct(s.gap)}` +
        ` ret4h=${pct(s.ret4h)} ret1h=${pct(s.ret1h)} dailyVol=${pct(s.dailyVol)}` +
        ` target=${pct(targets.get(symbol))} (${money(targets.get(symbol) * equity)})`,
    );
  }

  // Turn target weights into orders, largest dollar delta first.
  const rebalanceFloor = Math.max(350, 0.005 * equity);
  const planned = [];
  for (const symbol of SYMBOLS) {
    const s = signals.get(symbol);
    const position = held.get(symbol);
    const currentUsd = position ? num(position.market_value) : 0;
    const targetUsd = targets.get(symbol) * equity;
    const deltaUsd = targetUsd - currentUsd;
    if (Math.abs(deltaUsd) < rebalanceFloor && !fullExit.has(symbol)) continue;
    if (Math.abs(deltaUsd) < 1) continue;
    const side = deltaUsd > 0 ? "buy" : "sell";
    let qty = Math.abs(deltaUsd) / s.px;
    if (side === "sell" && position) {
      // A full exit sells the exact held quantity; delta/px would leave dust
      // behind whenever the signal price differs from the venue mark.
      qty = fullExit.has(symbol) ? num(position.qty) : Math.min(qty, num(position.qty));
    }
    if (!(qty > 0)) continue;
    planned.push({ symbol, side, qty, deltaUsd });
  }
  planned.sort((a, b) => Math.abs(b.deltaUsd) - Math.abs(a.deltaUsd));

  const tagState = { next: nextTagNumber(orders) };
  let placedCount = 0;
  for (const order of planned.slice(0, MAX_ORDERS_PER_TICK)) {
    log(
      `  plan ${order.side} ${order.symbol} qty=${formatQty(order.qty)}` +
        ` delta=${money(order.deltaUsd)}`,
    );
    await placeOrder({ ...order, tagState });
    placedCount++;
  }
  log(`tick done: ${placedCount} order(s) ${DRY_RUN ? "simulated" : "placed"}`);
  return placedCount;
}

async function main() {
  log(
    `meridian-crypto-trend start base=${API_BASE} commit8=${COMMIT8}` +
      ` once=${ONCE} flatten=${FORCE_FLATTEN} dry=${DRY_RUN}`,
  );
  if (ONCE) {
    await tick();
    return;
  }
  for (;;) {
    try {
      await tick();
    } catch (err) {
      console.error(`[${stamp()}] tick failed: ${err.message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, TICK_MS));
  }
}

main().catch((err) => {
  console.error(`[${stamp()}] fatal: ${err.stack || err.message}`);
  process.exit(1);
});
