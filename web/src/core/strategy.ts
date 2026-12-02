/**
 * Kestrel's decision core. Pure and deterministic: same inputs, same decision.
 * The language model (optional) never sits in this path; it can only propose Settings
 * through the copilot, and every setting is clamped by `clampSettings` and, on-chain,
 * by the vault's mandate.
 */

export type Risk = "conservative" | "balanced" | "aggressive";

export interface Settings {
  risk: Risk;
  maxTradePct: number; // % of NAV per trade (the vault caps this again)
  stopLossPct: number; // per-position stop-loss (the vault adds a drawdown breaker on top)
  takeProfitPct: number;
  minArbProfitBps: number; // minimum loop profit to fire an arbitrage
  spreadEntryBps: number; // DEX discount/premium vs reference needed to open/close
  intervalSec: number; // how often the agent thinks
  arbEnabled: boolean;
  spreadEnabled: boolean;
  paused: boolean;
  targetAsset: "HSK";
}

export const PRESETS: Record<Risk, Omit<Settings, "paused" | "targetAsset" | "arbEnabled" | "spreadEnabled" | "intervalSec">> = {
  conservative: { risk: "conservative", maxTradePct: 8, stopLossPct: 2, takeProfitPct: 3, minArbProfitBps: 40, spreadEntryBps: 120 },
  balanced: { risk: "balanced", maxTradePct: 15, stopLossPct: 4, takeProfitPct: 6, minArbProfitBps: 20, spreadEntryBps: 80 },
  aggressive: { risk: "aggressive", maxTradePct: 25, stopLossPct: 7, takeProfitPct: 12, minArbProfitBps: 10, spreadEntryBps: 50 },
};

export const DEFAULT_SETTINGS: Settings = {
  ...PRESETS.balanced, intervalSec: 20, arbEnabled: true, spreadEnabled: true, paused: false, targetAsset: "HSK",
};

export const LIMITS = {
  maxTradePct: [1, 25], stopLossPct: [0.5, 20], takeProfitPct: [0.5, 50], minArbProfitBps: [1, 500],
  spreadEntryBps: [10, 1000], intervalSec: [10, 3600],
} as const;

const clamp = (v: number, [lo, hi]: readonly [number, number]) => Math.min(hi, Math.max(lo, v));

export function clampSettings(s: Settings, mandateMaxTradePct = 25): Settings {
  return {
    ...s,
    maxTradePct: clamp(Math.min(s.maxTradePct, mandateMaxTradePct), LIMITS.maxTradePct),
    stopLossPct: clamp(s.stopLossPct, LIMITS.stopLossPct),
    takeProfitPct: clamp(s.takeProfitPct, LIMITS.takeProfitPct),
    minArbProfitBps: clamp(s.minArbProfitBps, LIMITS.minArbProfitBps),
    spreadEntryBps: clamp(s.spreadEntryBps, LIMITS.spreadEntryBps),
    intervalSec: clamp(s.intervalSec, LIMITS.intervalSec),
  };
}

export interface VaultView {
  nav: number; // base units (human)
  baseBal: number;
  assetBal: number;
  assetValue: number;
  hwm: number;
  dayStartNav?: number; // NAV at the start of the UTC day (daily-loss reference)
  floor: number;
  tradesToday: number;
  lastTradeAt: number; // unix s
  tripped: boolean;
  paused: boolean;
  agentExpiry: number;
  mandate: { maxTradeBps: number; maxAssetBps: number; cooldown: number; maxTradesPerDay: number; stopLossBps: number; maxSlippageBps: number; dailyLossBps?: number };
}

/** APRO pushes HSK/USD on a heartbeat; older than this, the oracle is ignored. Max allowed reference-vs-oracle gap. */
export const ORACLE_MAX_AGE_SEC = 6 * 3600;
export const ORACLE_MAX_DEV_BPS = 300;

export interface MarketView {
  now: number; // unix s
  pools: { fee: number; price: number }[];
  refPrice: number; // reference for the spread engine (CEX mid, or EMA on testnet)
  refSource: string;
  arb?: { buyFee: number; sellFee: number; baseIn: number; profit: number; profitBps: number; gapBps: number } | null;
  /** Independent on-chain oracle (APRO HSK/USD on mainnet) used to sanity-check the reference. */
  oracle?: { price: number; source: string; ageSec: number } | null;
  gasCostBase: number; // estimated gas of one tx, in base units
}

export interface Position { qty: number; avgCost: number } // asset qty and average cost in base per asset

export interface Check { rule: string; pass: boolean; detail: string }

export type Decision =
  | { kind: "hold"; reasons: string[]; checks: Check[]; score: number }
  | { kind: "trip"; reasons: string[]; checks: Check[]; score: number }
  | { kind: "arb"; buyFee: number; sellFee: number; baseIn: number; minProfit: number; reasons: string[]; checks: Check[]; score: number }
  | { kind: "buy" | "sell"; fee: number; amountIn: number; tag: "spread" | "take-profit" | "stop-loss" | "rebalance"; reasons: string[]; checks: Check[]; score: number };

const pct = (x: number) => `${(x * 100).toFixed(2)}%`;

/** The pool the agent trades directionally on: the deepest/primary one (the vault's reference pool). */
function primaryPool(m: MarketView, refFee: number) {
  return m.pools.find((p) => p.fee === refFee) ?? m.pools[0];
}

export function decide(s: Settings, v: VaultView, m: MarketView, pos: Position, refFee: number): Decision {
  const checks: Check[] = [];
  const add = (rule: string, pass: boolean, detail: string) => { checks.push({ rule, pass, detail }); return pass; };
  const hold = (...reasons: string[]): Decision => ({ kind: "hold", reasons, checks, score: 0 });

  // 0. Keeper duty: anyone may trip the breaker once NAV is below the floor.
  if (!v.tripped && v.floor > 0 && v.nav < v.floor) {
    add("circuit breaker", false, `NAV ${v.nav.toFixed(4)} < floor ${v.floor.toFixed(4)}`);
    return { kind: "trip", reasons: ["NAV fell below the on-chain stop floor: trip the breaker and unwind"], checks, score: 1 };
  }
  if (!add("vault live", !v.tripped && !v.paused, v.tripped ? "breaker tripped" : v.paused ? "paused by owner" : "armed")) return hold("Vault is not live.");
  if (!add("agent key valid", v.agentExpiry > m.now, `expires ${new Date(v.agentExpiry * 1000).toISOString().slice(0, 16)}Z`)) return hold("Agent key expired.");
  if (!add("agent running", !s.paused, s.paused ? "paused from chat" : "running")) return hold("Paused from the chat.");
  if (!add("trades left today", v.tradesToday < v.mandate.maxTradesPerDay, `${v.tradesToday}/${v.mandate.maxTradesPerDay}`)) return hold("Daily trade budget used.");

  const pool = primaryPool(m, refFee);
  const px = pool.price;
  const capPct = Math.min(s.maxTradePct, v.mandate.maxTradeBps / 100);
  // 3% headroom: the vault values HSK at its TWAP, the agent sees spot
  const cap = ((v.nav * capPct) / 100) * 0.97;
  const cooldownLeft = v.lastTradeAt + v.mandate.cooldown - m.now;

  // 1. Position exits first: stop-loss / take-profit on the agent's own cost basis.
  if (pos.qty > 0 && pos.avgCost > 0 && v.assetBal > 0) {
    const ret = px / pos.avgCost - 1;
    add("position P&L", true, `${pct(ret)} vs cost ${pos.avgCost.toPrecision(5)}`);
    if (ret <= -s.stopLossPct / 100) {
      const qty = Math.min(v.assetBal, pos.qty);
      return { kind: "sell", fee: pool.fee, amountIn: qty, tag: "stop-loss", score: 1, checks,
        reasons: [`Price ${px.toPrecision(5)} is ${pct(-ret)} below cost: stop-loss at ${s.stopLossPct}% fires.`, "De-risking sells are always allowed by the vault."] };
    }
    if (ret >= s.takeProfitPct / 100 && cooldownLeft <= 0) {
      const qty = Math.min(v.assetBal, pos.qty, cap / px);
      return { kind: "sell", fee: pool.fee, amountIn: qty, tag: "take-profit", score: 0.9, checks,
        reasons: [`Up ${pct(ret)} on the position, above the ${s.takeProfitPct}% take-profit.`] };
    }
  }

  // 2. Atomic fee-tier arbitrage: cannot lose base by construction (reverts otherwise).
  if (s.arbEnabled && m.arb) {
    const a = m.arb;
    const net = a.profit - m.gasCostBase;
    const okProfit = add("arb profit ≥ min", a.profitBps >= s.minArbProfitBps, `${a.profitBps} bps vs ${s.minArbProfitBps} bps`);
    const okGas = add("arb beats gas", net > 0, `net ${net.toPrecision(4)} ${""}after gas ${m.gasCostBase.toPrecision(3)}`);
    const size = Math.min(a.baseIn, cap * 0.999, v.baseBal * 0.999);
    const okSize = add("arb size ≤ cap & cash", size > 0, `size ${size.toPrecision(4)} (cap ${cap.toPrecision(4)}, cash ${v.baseBal.toPrecision(4)})`);
    if (okProfit && okGas && okSize) {
      const scaled = a.profit * (size / a.baseIn);
      return { kind: "arb", buyFee: a.buyFee, sellFee: a.sellFee, baseIn: size, minProfit: Math.max(scaled * 0.5, 0), score: Math.min(1, a.profitBps / 200), checks,
        reasons: [`Fee tiers disagree by ${(a.gapBps / 100).toFixed(2)}%: buy on ${a.buyFee / 10000}% pool, sell on ${a.sellFee / 10000}% pool.`,
          `Quoted loop profit ${a.profitBps} bps on ${size.toPrecision(4)} USDT; the vault reverts unless it ends with more USDT.`] };
    }
  }

  // 3. Inventory: keep enough cash to run arbitrage (bootstraps a vault funded in HSK only).
  if (s.arbEnabled && v.nav > 0 && v.baseBal < v.nav * 0.3 && v.assetBal > 0 && cooldownLeft <= 0) {
    const qty = Math.min(v.assetBal * 0.5, cap / px);
    add("cash buffer", false, `cash ${pct(v.baseBal / v.nav)} of NAV < 30%`);
    return { kind: "sell", fee: pool.fee, amountIn: qty, tag: "rebalance", score: 0.4, checks,
      reasons: [m.pools.length > 1
        ? "Cash is below 30% of NAV; sell some HSK so arbitrage has USDT to work with."
        : "Cash is below 30% of NAV; sell some HSK so the vault holds both sides (USDT to buy dips, HSK to sell rallies)."] };
  }

  // 4. Spread / mean reversion vs the reference.
  if (s.spreadEnabled && m.refPrice > 0) {
    const dev = (m.refPrice - px) / m.refPrice; // + = DEX trades at a discount
    // Cross-check the off-chain reference against an independent on-chain oracle; refuse to trade a spread if they disagree.
    if (m.oracle && m.oracle.price > 0 && m.oracle.ageSec < ORACLE_MAX_AGE_SEC) {
      const odev = Math.abs(m.refPrice - m.oracle.price) / m.oracle.price;
      if (!add("oracle agreement", odev * 10_000 <= ORACLE_MAX_DEV_BPS, `${m.refSource} vs ${m.oracle.source} ${(odev * 10_000).toFixed(0)} bps`))
        return hold(`${m.refSource} and ${m.oracle.source} disagree by ${(odev * 100).toFixed(2)}%; not trading the spread on a suspect reference.`);
    }
    add("spread vs reference", Math.abs(dev) * 10_000 >= s.spreadEntryBps, `${(dev * 10_000).toFixed(0)} bps vs ${m.refSource}`);
    if (!add("cooldown", cooldownLeft <= 0, cooldownLeft > 0 ? `${cooldownLeft}s left` : "ready")) return hold("Cooling down between directional trades.");
    if (dev * 10_000 >= s.spreadEntryBps) {
      const expCap = (v.nav * v.mandate.maxAssetBps) / 10_000 - v.assetValue;
      const strength = Math.min(1, (dev * 10_000) / (s.spreadEntryBps * 3));
      const size = Math.min(cap * (0.5 + 0.5 * strength), expCap * 0.98, v.baseBal * 0.99);
      if (add("exposure room", size > v.nav * 0.002, `room ${expCap.toPrecision(4)} USDT`)) {
        return { kind: "buy", fee: pool.fee, amountIn: size, tag: "spread", score: strength, checks,
          reasons: [`HSKSwap trades ${(dev * 100).toFixed(2)}% below ${m.refSource}; buy and wait for convergence.`] };
      }
    }
    if (-dev * 10_000 >= s.spreadEntryBps && v.assetBal > 0) {
      const strength = Math.min(1, (-dev * 10_000) / (s.spreadEntryBps * 3));
      const qty = Math.min(v.assetBal, (cap * (0.5 + 0.5 * strength)) / px);
      return { kind: "sell", fee: pool.fee, amountIn: qty, tag: "spread", score: strength, checks,
        reasons: [`HSKSwap trades ${(-dev * 100).toFixed(2)}% above ${m.refSource}; sell into the premium.`] };
    }
  }
  return hold("No edge above the thresholds. Waiting.");
}

/** Update an average-cost position after a fill. */
export function applyFill(p: Position, side: "buy" | "sell", qty: number, price: number): Position {
  if (side === "buy") {
    const q = p.qty + qty;
    return { qty: q, avgCost: q > 0 ? (p.qty * p.avgCost + qty * price) / q : 0 };
  }
  const q = Math.max(0, p.qty - qty);
  return { qty: q, avgCost: q > 0 ? p.avgCost : 0 };
}

/** Exponential moving average helper for the testnet reference. */
export function ema(prev: number | undefined, x: number, alpha = 0.1) {
  return prev === undefined || !isFinite(prev) ? x : prev + alpha * (x - prev);
}
