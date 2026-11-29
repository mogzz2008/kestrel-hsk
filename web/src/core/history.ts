import { type Address, type PublicClient, decodeEventLog, formatUnits, type Hex } from "viem";
import type { Deployment } from "./chains";
import { vaultAbi, factoryAbi } from "./generated";

export interface VaultEvent {
  kind: "trade" | "arb" | "stop" | "deposit" | "withdraw" | "mandate" | "agent" | "pause" | "other";
  block: bigint;
  tx: Hex;
  t?: number;
  title: string;
  detail: string;
  memo?: string;
  decisionHash?: Hex;
  navAfter?: number;
  pnlDelta?: number;
  vault: Address;
}

// HSK Chain public RPCs cap eth_getLogs at 5,000 blocks per call (it was 100k earlier in the event), and the error
// reply has no CORS header, so a browser only sees "failed to fetch". Stay under the cap, run a few chunks at a time,
// and halve a chunk if the node still refuses it.
const CHUNK = 4_900n;
const PARALLEL = 6;
const FALLBACK_WINDOW = 200_000n; // no known deploy block (e.g. a fresh mainnet factory): scan the recent window only

async function logsRange(client: PublicClient, address: Address | Address[], fromBlock: bigint, toBlock: bigint, retry = 2): Promise<any[]> {
  try { return await client.getLogs({ address, fromBlock, toBlock }); } catch (e) {
    if (retry > 0) { await new Promise((r) => setTimeout(r, 400 * (3 - retry))); return logsRange(client, address, fromBlock, toBlock, retry - 1); }
    if (toBlock - fromBlock < 200n) throw e;
    const mid = (fromBlock + toBlock) / 2n;
    return [...(await logsRange(client, address, fromBlock, mid)), ...(await logsRange(client, address, mid + 1n, toBlock))];
  }
}

async function chunkedLogs(client: PublicClient, address: Address | Address[], from: bigint) {
  const latest = await client.getBlockNumber();
  const start = from > 0n ? from : latest > FALLBACK_WINDOW ? latest - FALLBACK_WINDOW : 0n;
  const ranges: [bigint, bigint][] = [];
  for (let a = start; a <= latest; a += CHUNK + 1n) ranges.push([a, a + CHUNK > latest ? latest : a + CHUNK]);
  const out: any[] = [];
  for (let i = 0; i < ranges.length; i += PARALLEL) {
    const parts = await Promise.all(ranges.slice(i, i + PARALLEL).map(([f, t]) => logsRange(client, address, f, t)));
    out.push(...parts.flat());
  }
  return out;
}

export async function vaultHistory(client: PublicClient, d: Deployment, vaults: Address[]): Promise<VaultEvent[]> {
  if (!vaults.length) return [];
  const logs = await chunkedLogs(client, vaults, d.fromBlock ?? 0n);
  const B = d.base.decimals, A = d.asset.decimals;
  const nb = (x: bigint) => Number(formatUnits(x, B));
  const na = (x: bigint) => Number(formatUnits(x, A));
  const out: VaultEvent[] = [];
  for (const lg of logs) {
    let ev: any;
    try { ev = decodeEventLog({ abi: vaultAbi, data: lg.data, topics: lg.topics }); } catch { continue; }
    const a = ev.args;
    const base = { block: lg.blockNumber!, tx: lg.transactionHash!, vault: lg.address as Address };
    switch (ev.eventName) {
      case "TradeExecuted": {
        const qty = a.buyAsset ? na(a.amountOut) : na(a.amountIn);
        const usd = a.buyAsset ? nb(a.amountIn) : nb(a.amountOut);
        out.push({ ...base, kind: "trade", title: `${a.buyAsset ? "BUY" : "SELL"} ${qty.toPrecision(4)} HSK`, detail: `@ ${(usd / qty).toPrecision(5)} USDT · ${a.fee / 10000}% pool`, memo: a.memo, decisionHash: a.decisionHash, navAfter: nb(a.navAfter), pnlDelta: nb(a.navAfter) - nb(a.navBefore) });
        break;
      }
      case "ArbitrageExecuted":
        out.push({ ...base, kind: "arb", title: `ARB +${nb(a.profit).toPrecision(4)} USDT`, detail: `${nb(a.baseIn).toPrecision(4)} USDT · buy ${a.buyFee / 10000}% → sell ${a.sellFee / 10000}%`, memo: a.memo, decisionHash: a.decisionHash, navAfter: nb(a.navAfter), pnlDelta: nb(a.profit) });
        break;
      case "StopLossTriggered":
        out.push({ ...base, kind: "stop", title: "CIRCUIT BREAKER", detail: `NAV ${nb(a.nav).toPrecision(5)} < floor ${nb(a.floor).toPrecision(5)} · ${a.unwound ? "unwound to USDT" : "locked, unwind deferred"}` });
        break;
      case "Deposited":
        out.push({ ...base, kind: "deposit", title: "DEPOSIT", detail: `${(lg.topics[1] ?? "").toLowerCase().endsWith(d.base.address.slice(2).toLowerCase()) ? nb(a.amount).toPrecision(4) + " USDT" : na(a.amount).toPrecision(4) + " HSK"} (≈${nb(a.value).toPrecision(4)} USDT)`, navAfter: nb(a.navAfter) });
        break;
      case "Withdrawn":
        out.push({ ...base, kind: "withdraw", title: "WITHDRAW", detail: `≈${nb(a.value).toPrecision(4)} USDT to owner`, navAfter: nb(a.navAfter) });
        break;
      case "MandateSet": {
        const m = a.mandate;
        out.push({ ...base, kind: "mandate", title: "MANDATE", detail: `trade ≤${m.maxTradeBps / 100}% · stop ${m.stopLossBps / 100}% · day loss ${m.dailyLossBps / 100}% · HSK ≤${m.maxAssetBps / 100}% · slip ${m.maxSlippageBps / 100}%` });
        break;
      }
      case "AgentSet":
        out.push({ ...base, kind: "agent", title: "AGENT KEY", detail: `${String(a.agent).slice(0, 8)}… until ${new Date(Number(a.expiry) * 1000).toISOString().slice(0, 10)}` });
        break;
      case "Paused":
        out.push({ ...base, kind: "pause", title: "PAUSED", detail: `by ${String(a.by).slice(0, 8)}…` });
        break;
      default:
        break;
    }
  }
  return out.sort((x, y) => (x.block === y.block ? 0 : x.block < y.block ? -1 : 1));
}

export async function factoryVaults(client: PublicClient, d: Deployment): Promise<{ owner: Address; vault: Address; block: bigint }[]> {
  if (!d.kestrelFactory) return [];
  const logs = await chunkedLogs(client, d.kestrelFactory, d.fromBlock ?? 0n);
  const out: { owner: Address; vault: Address; block: bigint }[] = [];
  for (const lg of logs) {
    try {
      const ev: any = decodeEventLog({ abi: factoryAbi, data: lg.data, topics: lg.topics });
      if (ev.eventName === "VaultCreated") out.push({ owner: ev.args.owner, vault: ev.args.vault, block: lg.blockNumber! });
    } catch { /* */ }
  }
  return out;
}

// Block timestamps are cosmetic. The public testnet RPC rate-limits large JSON-RPC batches (and its error reply has
// no CORS header), so fetch a few blocks at a time, retry each with backoff, and leave a timestamp blank if it still fails.
const TIME_BATCH = 4;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function blockTime(client: PublicClient, b: bigint, tries = 4): Promise<number | undefined> {
  for (let i = 0; i < tries; i++) {
    try { return Number((await client.getBlock({ blockNumber: b })).timestamp); } catch { await sleep(300 * 2 ** i); }
  }
  return undefined;
}

export async function blockTimes(client: PublicClient, blocks: bigint[]): Promise<Map<bigint, number>> {
  const uniq = [...new Set(blocks.map(String))].map(BigInt);
  const m = new Map<bigint, number>();
  for (let i = 0; i < uniq.length; i += TIME_BATCH) {
    const part = uniq.slice(i, i + TIME_BATCH);
    const ts = await Promise.all(part.map((b) => blockTime(client, b)));
    part.forEach((b, k) => { if (ts[k] !== undefined) m.set(b, ts[k]!); });
    if (i + TIME_BATCH < uniq.length) await sleep(120);
  }
  return m;
}
