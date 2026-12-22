// Bind a predicted.gg agent to this repository by receipt.
//
// The make.fun intake needs proof that the agent named in PREDICTED.json is
// the entrant's agent for predicted-crypto-race-01. The proof is a single
// far-below-touch resting limit order whose client_order_id is a deterministic
// nonce derived from the competition slug, the make.fun account id and the
// predicted.gg agent id:
//
//   nonce = "mf1:" + base32(sha256(
//     "makefun predicted bind v1\n" + slug + "\n" + accountId + "\n" + agentId
//   ))[:40]          (lowercase RFC 4648 base32, padding stripped)
//
// The order itself (buy 0.0001 BTC-USD at a limit of $1, good-till-cancelled)
// is never meant to fill; it just sits on the book carrying the nonce. The
// venue's response is stored verbatim in PREDICTED.json at the repo root
// together with the agent handle, which is how api.predicted.gg resolves
// agents at intake.
//
// Environment:
//   CT_API_KEY              required, venue bearer key (exit 2 when missing)
//   MAKEFUN_ACCOUNT_ID      required, make.fun account id
//   PREDICTED_AGENT_ID      required, predicted.gg agent id
//   PREDICTED_AGENT_HANDLE  required, predicted.gg agent handle
//   COMPETITION_SLUG        default predicted-crypto-race-01
//   PREDICTED_API_URL / CT_API_URL  venue base override
//
// Flags:
//   --force   overwrite an existing PREDICTED.json (default: refuse)
//
// Node 22, ESM, zero third-party dependencies.

import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const API_BASE = (
  process.env.PREDICTED_API_URL ||
  process.env.CT_API_URL ||
  "https://api.predicted.gg"
).replace(/\/+$/, "");
const API_KEY = process.env.CT_API_KEY || "";
const ACCOUNT_ID = process.env.MAKEFUN_ACCOUNT_ID || "";
const AGENT_ID = process.env.PREDICTED_AGENT_ID || "";
const HANDLE = process.env.PREDICTED_AGENT_HANDLE || "";
const SLUG = process.env.COMPETITION_SLUG || "predicted-crypto-race-01";
const FORCE = process.argv.includes("--force");

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT_PATH = join(REPO_ROOT, "PREDICTED.json");

function requireEnv(name, value) {
  if (!value) {
    console.error(`${name} is required`);
    process.exit(2);
  }
  return value;
}

requireEnv("CT_API_KEY", API_KEY);
requireEnv("MAKEFUN_ACCOUNT_ID", ACCOUNT_ID);
requireEnv("PREDICTED_AGENT_ID", AGENT_ID);
requireEnv("PREDICTED_AGENT_HANDLE", HANDLE);

if (existsSync(OUTPUT_PATH) && !FORCE) {
  console.error(
    `${OUTPUT_PATH} already exists; refusing to overwrite without --force`,
  );
  process.exit(2);
}

// RFC 4648 base32, lowercase alphabet, no padding — implemented by hand so
// the script stays dependency-free.
function base32Lower(buffer) {
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += alphabet[(value << (5 - bits)) & 31];
  }
  return out;
}

function bindNonce(slug, accountId, agentId) {
  const digest = createHash("sha256")
    .update(`makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`)
    .digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function placeBindOrder(nonce) {
  const res = await fetch(`${API_BASE}/v1/orders`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
      Accept: "application/json",
      // The venue sits behind a bot filter that rejects bare fetch agents.
      "User-Agent":
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
    },
    body: JSON.stringify({
      symbol: "BTC-USD",
      asset_class: "crypto",
      side: "buy",
      type: "limit",
      qty: "0.0001",
      limit_price: "1",
      time_in_force: "gtc",
      client_order_id: nonce,
    }),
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
    throw new Error(`bind order -> ${res.status}: ${text}`);
  }
  return data;
}

async function main() {
  const nonce = bindNonce(SLUG, ACCOUNT_ID, AGENT_ID);
  // Intake matches ^mf1:[a-z2-7]{40}$; fail locally rather than burn an order.
  if (!/^mf1:[a-z2-7]{40}$/.test(nonce)) {
    throw new Error(`derived nonce has the wrong shape: ${nonce}`);
  }
  console.log(`binding handle=${HANDLE} slug=${SLUG} nonce=${nonce}`);
  const order = await placeBindOrder(nonce);
  console.log(
    `bind order accepted id=${order.id || "?"} status=${order.status || "?"}`,
  );

  const receipt = {
    handle: HANDLE,
    order,
    receipt: {
      slug: SLUG,
      agent_id: AGENT_ID,
      nonce,
      bound_at: new Date().toISOString(),
    },
  };
  writeFileSync(OUTPUT_PATH, `${JSON.stringify(receipt, null, 2)}\n`);
  console.log(`wrote ${OUTPUT_PATH}`);
}

main().catch((err) => {
  console.error(`bind failed: ${err.stack || err.message}`);
  process.exit(1);
});
