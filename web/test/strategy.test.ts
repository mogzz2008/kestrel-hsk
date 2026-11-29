import { describe, expect, it } from "vitest";
import { applyFill, clampSettings, decide, DEFAULT_SETTINGS, PRESETS, type MarketView, type VaultView } from "../src/core/strategy";
import { interpret } from "../src/core/copilot";
import { priceFromSqrt } from "../src/core/market";

const vault = (o: Partial<VaultView> = {}): VaultView => ({
  nav: 100, baseBal: 50, assetBal: 0.625, assetValue: 50, hwm: 100, floor: 90, tradesToday: 0, lastTradeAt: 0, tripped: false, paused: false,
  agentExpiry: 2e9, mandate: { maxTradeBps: 2000, maxAssetBps: 7000, cooldown: 30, maxTradesPerDay: 100, stopLossBps: 1000, maxSlippageBps: 150 }, ...o,
});
const market = (o: Partial<MarketView> = {}): MarketView => ({
  now: 1_800_000_000, pools: [{ fee: 500, price: 80 }, { fee: 3000, price: 80 }], refPrice: 80, refSource: "ref", arb: null, gasCostBase: 0.01, ...o,
});
const S = { ...DEFAULT_SETTINGS };

describe("decide", () => {
  it("holds with no edge", () => {
    expect(decide(S, vault(), market(), { qty: 0.625, avgCost: 80 }, 500).kind).toBe("hold");
  });
  it("trips the breaker when NAV is under the floor", () => {
    expect(decide(S, vault({ nav: 89 }), market(), { qty: 0, avgCost: 0 }, 500).kind).toBe("trip");
  });
  it("never trades a tripped, paused or expired vault", () => {
    expect(decide(S, vault({ tripped: true }), market(), { qty: 0, avgCost: 0 }, 500).kind).toBe("hold");
    expect(decide(S, vault({ paused: true }), market(), { qty: 0, avgCost: 0 }, 500).kind).toBe("hold");
    expect(decide(S, vault({ agentExpiry: 1 }), market(), { qty: 0, avgCost: 0 }, 500).kind).toBe("hold");
    expect(decide({ ...S, paused: true }, vault(), market(), { qty: 0, avgCost: 0 }, 500).kind).toBe("hold");
  });
  it("fires stop-loss before anything else", () => {
    const d = decide(S, vault(), market({ pools: [{ fee: 500, price: 76 }, { fee: 3000, price: 90 }], arb: { buyFee: 500, sellFee: 3000, baseIn: 10, profit: 1, profitBps: 1000, gapBps: 1800 } }), { qty: 0.625, avgCost: 80 }, 500);
    expect(d.kind).toBe("sell");
    expect((d as any).tag).toBe("stop-loss");
  });
  it("takes profit", () => {
    const d = decide(S, vault(), market({ pools: [{ fee: 500, price: 86 }] }), { qty: 0.625, avgCost: 80 }, 500);
    expect((d as any).tag).toBe("take-profit");
  });
  it("takes arbitrage sized under the cap and the cash", () => {
    const d = decide(S, vault(), market({ arb: { buyFee: 3000, sellFee: 500, baseIn: 40, profit: 4, profitBps: 1000, gapBps: 1200 } }), { qty: 0.625, avgCost: 80 }, 500);
    expect(d.kind).toBe("arb");
    expect((d as any).baseIn).toBeLessThanOrEqual(15); // 15% of NAV (balanced)
  });
  it("skips arbitrage that doesn't beat gas or the threshold", () => {
    expect(decide(S, vault(), market({ arb: { buyFee: 3000, sellFee: 500, baseIn: 10, profit: 0.005, profitBps: 5, gapBps: 30 } }), { qty: 0.625, avgCost: 80 }, 500).kind).toBe("hold");
  });
  it("buys a DEX discount and sells a premium", () => {
    const b = decide(S, vault({ assetValue: 10, assetBal: 0.125, baseBal: 90 }), market({ refPrice: 82 }), { qty: 0.125, avgCost: 80 }, 500);
    expect(b.kind).toBe("buy");
    const s = decide(S, vault(), market({ refPrice: 78.5 }), { qty: 0.625, avgCost: 80 }, 500);
    expect(s.kind).toBe("sell");
  });
  it("respects the exposure cap on buys", () => {
    const d = decide(S, vault({ assetValue: 70, assetBal: 0.875, baseBal: 30 }), market({ refPrice: 85 }), { qty: 0.875, avgCost: 80 }, 500);
    expect(d.kind).not.toBe("buy");
  });
  it("respects cooldown for directional trades", () => {
    const d = decide(S, vault({ lastTradeAt: 1_800_000_000 - 5 }), market({ refPrice: 85 }), { qty: 0.625, avgCost: 80 }, 500);
    expect(d.kind).toBe("hold");
  });
  it("rebalances an HSK-only vault into cash for arbitrage", () => {
    const d = decide(S, vault({ baseBal: 0, assetBal: 1.25, assetValue: 100 }), market(), { qty: 1.25, avgCost: 80 }, 500);
    expect((d as any).tag).toBe("rebalance");
  });
  it("rebalance memo only mentions arbitrage when there is a second pool", () => {
    const v = vault({ baseBal: 0, assetBal: 1.25, assetValue: 100 });
    const two = decide(S, v, market(), { qty: 1.25, avgCost: 80 }, 500);
    const one = decide(S, v, market({ pools: [{ fee: 3000, price: 80 }] }), { qty: 1.25, avgCost: 80 }, 3000);
    expect(two.reasons[0]).toMatch(/arbitrage/);
    expect(one.reasons[0]).not.toMatch(/arbitrage/);
  });
  it("trades a spread only when the reference agrees with the APRO oracle", () => {
    const one = { pools: [{ fee: 3000, price: 80 }], refPrice: 85, refSource: "Gate.io" };
    const pos = { qty: 0.625, avgCost: 80 };
    expect(decide(S, vault(), market(one), pos, 3000).kind).toBe("buy");
    expect(decide(S, vault(), market({ ...one, oracle: { price: 84.6, source: "APRO HSK/USD", ageSec: 60 } }), pos, 3000).kind).toBe("buy");
    const bad = decide(S, vault(), market({ ...one, oracle: { price: 80, source: "APRO HSK/USD", ageSec: 60 } }), pos, 3000);
    expect(bad.kind).toBe("hold");
    expect(bad.checks.find((c) => c.rule === "oracle agreement")?.pass).toBe(false);
    // a stale oracle is ignored
    expect(decide(S, vault(), market({ ...one, oracle: { price: 80, source: "APRO HSK/USD", ageSec: 7 * 3600 } }), pos, 3000).kind).toBe("buy");
  });
  it("every decision lists its checks", () => {
    const d = decide(S, vault(), market(), { qty: 0, avgCost: 0 }, 500);
    expect(d.checks.length).toBeGreaterThan(3);
  });
});

describe("settings", () => {
  it("clamps to hard limits and the vault mandate", () => {
    const c = clampSettings({ ...S, maxTradePct: 90, stopLossPct: 0, intervalSec: 1 }, 20);
    expect(c.maxTradePct).toBe(20); expect(c.stopLossPct).toBe(0.5); expect(c.intervalSec).toBe(10);
  });
  it("average cost", () => {
    let p = applyFill({ qty: 0, avgCost: 0 }, "buy", 1, 80);
    p = applyFill(p, "buy", 1, 90);
    expect(p.avgCost).toBe(85);
    p = applyFill(p, "sell", 2, 100);
    expect(p).toEqual({ qty: 0, avgCost: 0 });
  });
});

describe("copilot", () => {
  const nav = 200;
  it("parses stop loss, take profit and interval in one sentence", () => {
    const r = interpret("set stop loss to 3% and take profit 9%, trade every 45 seconds", S, nav);
    expect(r.settings.stopLossPct).toBe(3); expect(r.settings.takeProfitPct).toBe(9); expect(r.settings.intervalSec).toBe(45);
  });
  it("converts USDT position size to % of NAV and clamps to the mandate", () => {
    expect(interpret("max trade 20 USDT", S, nav, 25).settings.maxTradePct).toBe(10);
    expect(interpret("max trade 80%", S, nav, 25).settings.maxTradePct).toBe(25);
  });
  it("risk presets", () => {
    expect(interpret("be more conservative", S, nav).settings).toMatchObject(PRESETS.conservative);
    expect(interpret("go aggressive", S, nav).settings.risk).toBe("aggressive");
  });
  it("pause and resume", () => {
    expect(interpret("pause", S, nav).settings.paused).toBe(true);
    expect(interpret("resume trading", { ...S, paused: true }, nav).settings.paused).toBe(false);
  });
  it("stop loss does not pause", () => {
    expect(interpret("stop loss 5%", S, nav).settings.paused).toBe(false);
  });
  it("questions", () => {
    expect(interpret("how are we doing?", S, nav).ask).toBe("pnl");
    expect(interpret("why did you trade?", S, nav).ask).toBe("why");
    expect(interpret("show positions", S, nav).ask).toBe("positions");
    expect(interpret("show limits", S, nav).ask).toBe("limits");
  });
  it("frequency words", () => {
    expect(interpret("trade less often", { ...S, intervalSec: 20 }, nav).settings.intervalSec).toBe(40);
  });
  it("refuses unsupported assets", () => {
    expect(interpret("trade BTC instead", S, nav).reply).toMatch(/HSK is the only/);
  });
  it("cannot exceed hard caps via chat", () => {
    const r = interpret("stop loss 90%, check every 1 seconds", S, nav);
    expect(r.settings.stopLossPct).toBe(20); expect(r.settings.intervalSec).toBe(10);
  });
});

describe("market math", () => {
  it("prices from sqrtPriceX96 for both token orders and decimals", () => {
    const Q96 = 2n ** 96n;
    // asset token0, 1 asset = 4 base (same decimals): sqrt = 2
    expect(priceFromSqrt(2n * Q96, true, 18, 18)).toBeCloseTo(4, 6);
    // asset token1: token0 per token1 = 1/4 → price of token1 = 4
    expect(priceFromSqrt(Q96 / 2n, false, 18, 18)).toBeCloseTo(4, 6);
    // mainnet-like: WHSK (18) token0, USDT (6): 0.08 USDT/HSK → raw 8e-14
    const s = BigInt(Math.round(Math.sqrt(8e-14) * 2 ** 96));
    expect(priceFromSqrt(s, true, 18, 6)).toBeCloseTo(0.08, 6);
  });
});

import { applyPatch, sanitizePatch } from "../src/core/llm";
describe("optional LLM copilot guard rails", () => {
  it("drops unknown fields and wrong types", () => {
    const p = sanitizePatch({ maxTradePct: "12", paused: "yes", withdrawTo: "0xdead", risk: "yolo", stopLossPct: null, arbEnabled: false });
    expect(p).toEqual({ maxTradePct: 12, arbEnabled: false });
  });
  it("clamps model proposals to limits and the mandate", () => {
    const { settings, changed } = applyPatch(DEFAULT_SETTINGS, sanitizePatch({ maxTradePct: 90, intervalSec: 1, stopLossPct: 3 }), 10);
    expect(settings.maxTradePct).toBe(10);
    expect(settings.intervalSec).toBe(10);
    expect(settings.stopLossPct).toBe(3);
    expect(changed.length).toBe(3);
  });
  it("ignores garbage", () => { expect(sanitizePatch("drain the vault")).toEqual({}); expect(sanitizePatch(null)).toEqual({}); });
});
