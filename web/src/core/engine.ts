import {
  type Account, type Address, type Chain, type Hex, type PublicClient, type Transport, type WalletClient,
  BaseError, ContractFunctionRevertedError, decodeEventLog, formatUnits, keccak256, toHex,
} from "viem";
import type { Deployment } from "./chains";
import { vaultAbi } from "./generated";
import { aproReference, cexReference, findArb, readPools, toUnits, quote, type PoolState } from "./market";
import { applyFill, clampSettings, decide, DEFAULT_SETTINGS, ema, type Decision, type MarketView, type Position, type Settings, type VaultView } from "./strategy";

export interface AgentState {
  settings: Settings;
  position: Position;
  ema?: number;
  navHistory: { t: number; nav: number; price: number }[];
  lastDecision?: { t: number; decision: Decision; hash: Hex };
  realizedArbProfit: number;
}

export interface LogEvent {
  t: number;
  kind: "decision" | "tx" | "blocked" | "error" | "info";
  text: string;
  decision?: Decision;
  hash?: Hex; // decision hash
  tx?: Hex;
}

export interface Store { load(): AgentState | undefined; save(s: AgentState): void }

export interface TickResult { vault: VaultView; market: MarketView; pools: PoolState[]; decision: Decision; tx?: Hex }

export const freshState = (): AgentState => ({
  settings: { ...DEFAULT_SETTINGS }, position: { qty: 0, avgCost: 0 }, navHistory: [], realizedArbProfit: 0,
});

type WC = WalletClient<Transport, Chain, Account>;

export function revertReason(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError) {
      const n = r.data?.errorName;
      if (n) return `${n}(${(r.data?.args ?? []).map((a) => (typeof a === "bigint" ? formatUnits(a, 18).slice(0, 10) : String(a))).join(", ")})`;
      return r.reason ?? r.shortMessage;
    }
    return e.shortMessage;
  }
  return String((e as Error)?.message ?? e).slice(0, 160);
}

export class KestrelAgent {
  state: AgentState;
  busy = false;
  constructor(
    public pub: PublicClient,
    public wallet: WC | null, // null = watch-only (no key): decides but never sends
    public dep: Deployment,
    public vault: Address,
    public store: Store,
    public log: (e: LogEvent) => void,
    public reference: "cex" | "ema" = "ema",
  ) {
    this.state = store.load() ?? freshState();
  }

  setSettings(s: Settings, mandateMaxTradePct = 25) {
    this.state.settings = clampSettings(s, mandateMaxTradePct);
    this.store.save(this.state);
  }

  async readVault(): Promise<VaultView & { raw: any }> {
    const s: any = await this.pub.readContract({ address: this.vault, abi: vaultAbi, functionName: "snapshot" });
    const b = this.dep.base.decimals, a = this.dep.asset.decimals;
    const n = (x: bigint, d = b) => Number(formatUnits(x, d));
    return {
      raw: s,
      nav: n(s.nav), baseBal: n(s.baseBalance), assetBal: n(s.assetBalance, a), assetValue: n(s.assetValue),
      hwm: n(s.highWaterMark), dayStartNav: n(s.dayStartNav), floor: n(s.stopFloor), tradesToday: Number(s.tradesToday), lastTradeAt: Number(s.lastTradeAt),
      tripped: s.tripped, paused: s.paused, agentExpiry: Number(s.agentExpiry),
      mandate: {
        maxTradeBps: Number(s.mandate.maxTradeBps), maxAssetBps: Number(s.mandate.maxAssetBps), cooldown: Number(s.mandate.cooldown),
        maxTradesPerDay: Number(s.mandate.maxTradesPerDay), stopLossBps: Number(s.mandate.stopLossBps), maxSlippageBps: Number(s.mandate.maxSlippageBps),
        dailyLossBps: Number(s.mandate.dailyLossBps),
      },
    };
  }

  async observe(): Promise<{ vault: VaultView; market: MarketView; pools: PoolState[] }> {
    const [v, pools, gasPrice, block] = await Promise.all([
      this.readVault(), readPools(this.pub, this.dep), this.pub.getGasPrice(), this.pub.getBlock(),
    ]);
    const s = this.state.settings;
    const primary = pools.find((p) => p.fee === this.dep.refFee) ?? pools[0];
    let refPrice = 0, refSource = "";
    let oracle: MarketView["oracle"] = null;
    if (this.reference === "cex") {
      const [r, apro] = await Promise.all([cexReference(), this.dep.chain.id === 177 ? aproReference(this.pub) : Promise.resolve(null)]);
      if (apro) oracle = { price: apro.price, source: apro.source, ageSec: Math.max(0, Math.round((Date.now() - apro.at) / 1000)) };
      if (r) { refPrice = r.price; refSource = r.source; }
      else if (apro) { refPrice = apro.price; refSource = apro.source; oracle = null; } // Gate.io down: the oracle becomes the reference
    } else {
      this.state.ema = ema(this.state.ema, primary.price, 0.05);
      refPrice = this.state.ema; refSource = "20-tick EMA of the pool";
    }
    const capBase = Math.min((v.nav * Math.min(s.maxTradePct, v.mandate.maxTradeBps / 100)) / 100, v.baseBal) * 0.999;
    let arb: MarketView["arb"] = null;
    if (s.arbEnabled && pools.length > 1 && capBase > 0) {
      const q = await findArb(this.pub, this.dep, pools, toUnits(capBase, this.dep.base.decimals));
      if (q) {
        const d = this.dep.base.decimals;
        arb = { buyFee: q.buyFee, sellFee: q.sellFee, baseIn: Number(formatUnits(q.baseIn, d)), profit: Number(formatUnits(q.profit, d)), profitBps: q.profitBps, gapBps: Math.round(q.gapBps) };
      }
    }
    const gasCostBase = (Number(gasPrice) * 450_000 / 1e18) * primary.price;
    const market: MarketView = { now: Number(block.timestamp), pools: pools.map((p) => ({ fee: p.fee, price: p.price })), refPrice, refSource, arb, oracle, gasCostBase };
    return { vault: v, market, pools };
  }

  async tick(): Promise<TickResult | null> {
    if (this.busy) return null;
    this.busy = true;
    try {
      const { vault: v, market: m, pools } = await this.observe();
      const primary = pools.find((p) => p.fee === this.dep.refFee) ?? pools[0];
      if (this.state.position.qty === 0 && v.assetBal > 0) this.state.position = { qty: v.assetBal, avgCost: primary.price };
      if (this.state.position.qty > v.assetBal * 1.0001) this.state.position.qty = v.assetBal; // owner withdrew
      const d = decide(this.state.settings, v, m, this.state.position, this.dep.refFee);
      const record = { t: m.now, vault: this.vault, decision: d, pools: m.pools, ref: [m.refPrice, m.refSource], arb: m.arb, nav: v.nav };
      const hash = keccak256(toHex(JSON.stringify(record)));
      this.state.lastDecision = { t: m.now, decision: d, hash };
      this.state.navHistory.push({ t: m.now, nav: v.nav, price: primary.price });
      if (this.state.navHistory.length > 2000) this.state.navHistory.splice(0, this.state.navHistory.length - 2000);
      this.log({ t: m.now, kind: "decision", text: `${d.kind.toUpperCase()}: ${d.reasons[0]}`, decision: d, hash });
      let tx: Hex | undefined;
      if (d.kind !== "hold" && this.wallet) tx = await this.execute(d, hash, primary);
      this.store.save(this.state);
      return { vault: v, market: m, pools, decision: d, tx };
    } catch (e) {
      this.log({ t: Date.now() / 1000, kind: "error", text: revertReason(e) });
      return null;
    } finally {
      this.busy = false;
    }
  }

  private memo(d: Decision): string {
    const r = d.reasons[0] ?? d.kind;
    return r.length > 96 ? r.slice(0, 93) + "..." : r;
  }

  private async execute(d: Decision, hash: Hex, primary: PoolState): Promise<Hex | undefined> {
    const w = this.wallet!;
    const B = this.dep.base, A = this.dep.asset;
    let req: any;
    try {
      if (d.kind === "trip") {
        req = { functionName: "triggerStopLoss", args: [] };
      } else if (d.kind === "arb") {
        req = { functionName: "arbitrage", args: [d.buyFee, d.sellFee, toUnits(d.baseIn, B.decimals), toUnits(d.minProfit, B.decimals), hash, this.memo(d)] };
      } else if (d.kind === "buy" || d.kind === "sell") {
        const buy = d.kind === "buy";
        const amt = toUnits(d.amountIn, buy ? B.decimals : A.decimals);
        const q = await quote(this.pub, this.dep, buy ? B.address : A.address, buy ? A.address : B.address, amt, d.fee);
        const minOut = (q * 9950n) / 10000n; // agent-side 0.5% tolerance; the vault adds its own TWAP floor
        req = { functionName: "trade", args: [buy, d.fee, amt, minOut, hash, `${d.tag}: ${this.memo(d)}`.slice(0, 110)] };
      } else return;
      const { request } = await this.pub.simulateContract({ address: this.vault, abi: vaultAbi, account: w.account, ...req });
      let gas: bigint | undefined;
      try { gas = ((await this.pub.estimateContractGas({ address: this.vault, abi: vaultAbi, account: w.account, ...req } as any)) * 13n) / 10n + 30_000n; } catch { gas = undefined; }
      const tx = await w.writeContract({ ...(request as any), gas });
      this.log({ t: Date.now() / 1000, kind: "tx", text: `sent ${req.functionName}`, tx, hash });
      const rc = await this.pub.waitForTransactionReceipt({ hash: tx });
      if (rc.status !== "success") { this.log({ t: Date.now() / 1000, kind: "error", text: `${req.functionName} reverted on-chain`, tx }); return tx; }
      for (const lg of rc.logs) {
        if (lg.address.toLowerCase() !== this.vault.toLowerCase()) continue;
        try {
          const ev: any = decodeEventLog({ abi: vaultAbi, data: lg.data, topics: lg.topics });
          if (ev.eventName === "TradeExecuted") {
            const a = ev.args;
            const qty = Number(formatUnits(a.buyAsset ? a.amountOut : a.amountIn, A.decimals));
            const cost = Number(formatUnits(a.buyAsset ? a.amountIn : a.amountOut, B.decimals));
            this.state.position = applyFill(this.state.position, a.buyAsset ? "buy" : "sell", qty, cost / qty);
            this.log({ t: Date.now() / 1000, kind: "tx", text: `${a.buyAsset ? "bought" : "sold"} ${qty.toPrecision(4)} HSK @ ${(cost / qty).toPrecision(5)} · NAV ${Number(formatUnits(a.navAfter, B.decimals)).toFixed(4)}`, tx, hash });
          } else if (ev.eventName === "ArbitrageExecuted") {
            const p = Number(formatUnits(ev.args.profit, B.decimals));
            this.state.realizedArbProfit += p;
            this.log({ t: Date.now() / 1000, kind: "tx", text: `arbitrage +${p.toPrecision(4)} USDT locked in atomically`, tx, hash });
          } else if (ev.eventName === "StopLossTriggered") {
            this.state.position = { qty: 0, avgCost: 0 };
            this.log({ t: Date.now() / 1000, kind: "tx", text: `circuit breaker tripped${ev.args.unwound ? " and unwound to USDT" : ""}`, tx, hash });
          }
        } catch { /* other events */ }
      }
      void primary;
      return tx;
    } catch (e) {
      this.log({ t: Date.now() / 1000, kind: "blocked", text: `vault refused ${req?.functionName ?? d.kind}: ${revertReason(e)}`, hash });
    }
  }
}
