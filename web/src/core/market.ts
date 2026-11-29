import { type PublicClient, type Address, formatUnits, parseUnits } from "viem";
import type { Deployment } from "./chains";
import { dexFactoryAbi, poolAbi, quoterAbi } from "./abis";

export interface PoolState {
  fee: number;
  address: Address;
  price: number; // base per 1 asset, human units
  tick: number;
  liquidity: bigint;
}

export interface ArbQuote {
  buyFee: number; // buy the asset here (cheap)
  sellFee: number; // sell it here (rich)
  baseIn: bigint;
  baseOut: bigint;
  profit: bigint;
  profitBps: number;
  gapBps: number; // raw price gap between the two pools
}

const Q96 = 2n ** 96n;
const poolCache = new Map<string, Address>();

/** Price of 1 asset in base (human units) from sqrtPriceX96. */
export function priceFromSqrt(sqrtPriceX96: bigint, assetIsToken0: boolean, assetDec: number, baseDec: number): number {
  const s = Number(sqrtPriceX96) / Number(Q96);
  const raw = s * s; // token1 per token0, raw units
  const p = assetIsToken0 ? raw : 1 / raw;
  return p * 10 ** (assetDec - baseDec);
}

export async function poolAddress(client: PublicClient, d: Deployment, fee: number): Promise<Address> {
  const k = `${d.chain.id}:${fee}`;
  const hit = poolCache.get(k);
  if (hit) return hit;
  const a = (await client.readContract({
    address: d.dexFactory, abi: dexFactoryAbi, functionName: "getPool", args: [d.base.address, d.asset.address, fee],
  })) as Address;
  poolCache.set(k, a);
  return a;
}

export async function readPools(client: PublicClient, d: Deployment): Promise<PoolState[]> {
  const assetIsToken0 = d.asset.address.toLowerCase() < d.base.address.toLowerCase();
  return Promise.all(
    d.fees.map(async (fee) => {
      const address = await poolAddress(client, d, fee);
      const [slot0, liquidity] = await Promise.all([
        client.readContract({ address, abi: poolAbi, functionName: "slot0" }),
        client.readContract({ address, abi: poolAbi, functionName: "liquidity" }),
      ]);
      const [sqrtPriceX96, tick] = slot0 as readonly [bigint, number, ...unknown[]];
      return {
        fee, address, tick: Number(tick), liquidity: liquidity as bigint,
        price: priceFromSqrt(sqrtPriceX96, assetIsToken0, d.asset.decimals, d.base.decimals),
      };
    }),
  );
}

export async function quote(client: PublicClient, d: Deployment, tokenIn: Address, tokenOut: Address, amountIn: bigint, fee: number): Promise<bigint> {
  const { result } = await client.simulateContract({
    address: d.quoter, abi: quoterAbi, functionName: "quoteExactInputSingle",
    args: [{ tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n }],
  });
  return result[0];
}

/** Quote the full two-leg loop (base -> asset on buyFee -> base on sellFee). */
export async function quoteLoop(client: PublicClient, d: Deployment, buyFee: number, sellFee: number, baseIn: bigint): Promise<bigint> {
  const mid = await quote(client, d, d.base.address, d.asset.address, baseIn, buyFee);
  return quote(client, d, d.asset.address, d.base.address, mid, sellFee);
}

/**
 * Find the most profitable loop size up to `maxBase`. Geometric grid, then a short
 * ternary refinement around the best grid point (profit is concave in size for V3).
 */
export async function findArb(client: PublicClient, d: Deployment, pools: PoolState[], maxBase: bigint): Promise<ArbQuote | null> {
  if (pools.length < 2 || maxBase <= 0n) return null;
  const sorted = [...pools].sort((a, b) => a.price - b.price);
  const cheap = sorted[0], rich = sorted[sorted.length - 1];
  const gapBps = ((rich.price - cheap.price) / cheap.price) * 10_000;
  if (gapBps < 5) return null;
  const evalSize = async (x: bigint) => {
    try { return (await quoteLoop(client, d, cheap.fee, rich.fee, x)) - x; } catch { return -(2n ** 200n); }
  };
  const grid: bigint[] = [];
  for (let f = 1; f <= 64; f *= 2) grid.push((maxBase * BigInt(f)) / 64n);
  let best = 0n, bestP = -(2n ** 200n), bi = 0;
  const profits = await Promise.all(grid.map(evalSize));
  profits.forEach((p, i) => { if (p > bestP) { bestP = p; best = grid[i]; bi = i; } });
  let lo = bi > 0 ? grid[bi - 1] : 0n, hi = bi < grid.length - 1 ? grid[bi + 1] : maxBase;
  for (let i = 0; i < 6 && hi - lo > maxBase / 500n; i++) {
    const m1 = lo + (hi - lo) / 3n, m2 = hi - (hi - lo) / 3n;
    const [p1, p2] = await Promise.all([evalSize(m1), evalSize(m2)]);
    if (p1 > bestP) { bestP = p1; best = m1; }
    if (p2 > bestP) { bestP = p2; best = m2; }
    if (p1 < p2) lo = m1; else hi = m2;
  }
  if (best === 0n) return null;
  return {
    buyFee: cheap.fee, sellFee: rich.fee, baseIn: best, baseOut: best + bestP, profit: bestP,
    profitBps: Number((bestP * 10_000n) / best), gapBps,
  };
}

export interface Reference { price: number; source: string; at: number }

/** APRO HSK/USD price feed on HSK Chain mainnet (an officially listed HSK Chain oracle; AggregatorV3 interface, 8 dp). */
export const APRO_HSK_USD = "0x86CE42c1b714149Dc3A7b17169EF67b5F78A224b" as const;
const aggregatorAbi = [{ type: "function", name: "latestRoundData", stateMutability: "view", inputs: [], outputs: [
  { name: "roundId", type: "uint80" }, { name: "answer", type: "int256" }, { name: "startedAt", type: "uint256" }, { name: "updatedAt", type: "uint256" }, { name: "answeredInRound", type: "uint80" }] }] as const;
export async function aproReference(pub: PublicClient): Promise<Reference | null> {
  try {
    const r = await pub.readContract({ address: APRO_HSK_USD, abi: aggregatorAbi, functionName: "latestRoundData" });
    const price = Number(r[1]) / 1e8;
    return price > 0 ? { price, source: "APRO HSK/USD", at: Number(r[3]) * 1000 } : null;
  } catch { return null; }
}

/** Off-chain reference price for HSK (Gate.io spot, CORS-enabled). */
export async function cexReference(): Promise<Reference | null> {
  try {
    const r = await fetch("https://api.gateio.ws/api/v4/spot/tickers?currency_pair=HSK_USDT");
    const j = await r.json();
    const bid = Number(j[0].highest_bid), ask = Number(j[0].lowest_ask);
    const mid = bid && ask ? (bid + ask) / 2 : Number(j[0].last);
    return { price: mid, source: "Gate.io HSK/USDT mid", at: Date.now() };
  } catch { return null; }
}

export const fmt = (v: bigint, dec: number, dp = 4) => Number(formatUnits(v, dec)).toFixed(dp);
export const toUnits = (v: number, dec: number) => parseUnits(v.toFixed(Math.min(dec, 12)), dec);
