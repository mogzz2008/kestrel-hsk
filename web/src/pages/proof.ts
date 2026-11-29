import type { Address } from "viem";
import { $, clock, esc, short, sig } from "../ui/dom";
import { pubTest } from "../app";
import { explorerAddr, explorerTx, TESTNET } from "../core/chains";
import { blockTimes, factoryVaults, vaultHistory } from "../core/history";

export function renderProof(root: HTMLElement) {
  const d = TESTNET;
  root.innerHTML = `
    <section class="hero" style="grid-template-columns:1fr"><div>
      <h1>Every trade, <em>on-chain</em>.</h1>
      <p>Nothing here comes from a server. This page reads the Kestrel factory and every vault it created straight from ${d.label} logs.
      Each trade event carries the <b>keccak256 hash</b> of the agent's full decision record (prices, thresholds, every risk check), written before the trade could happen,
      plus a human-readable memo. Arbitrage events show the USDT the vault ended with versus what it started with.</p>
      <p style="font-size:13px">Factory <a class="num" target="_blank" href="${explorerAddr(d, d.kestrelFactory!)}">${d.kestrelFactory}</a></p>
    </div></section>
    <div class="kpis" style="grid-template-columns:repeat(4,1fr);margin-bottom:18px" id="pk"></div>
    <div class="card"><h3>All vault events<span class="r" id="pcount">loading…</span></h3><div class="tape" style="max-height:none" id="plist"></div></div>`;

  (async () => {
    const vs = await factoryVaults(pubTest, d);
    const list = vs.map((v) => v.vault) as Address[];
    const h = await vaultHistory(pubTest, d, list);
    const times = await blockTimes(pubTest, h.map((x) => x.block));
    const arbs = h.filter((x) => x.kind === "arb"), trades = h.filter((x) => x.kind === "trade"), stops = h.filter((x) => x.kind === "stop");
    const kpi = (l: string, v: string, s: string, cls = "") => `<div class="kpi"><div class="l">${l}</div><div class="v ${cls}">${v}</div><div class="s">${s}</div></div>`;
    $("#pk", root).innerHTML = kpi("Vaults", String(list.length), "created through the factory") +
      kpi("Atomic arbitrage", String(arbs.length), `+${arbs.reduce((a, x) => a + (x.pnlDelta ?? 0), 0).toFixed(4)} USDT locked in`, "up") +
      kpi("Directional trades", String(trades.length), "spread · rebalance · TP/SL") +
      kpi("Breaker trips", String(stops.length), "permissionless stop-loss");
    $("#pcount", root).textContent = `${h.length} events`;
    $("#plist", root).innerHTML = [...h].reverse().map((x) => {
      const t = times.get(x.block);
      const tg = x.kind === "trade" ? (x.title.startsWith("BUY") ? "buy" : "sell") : x.kind === "arb" ? "arb" : x.kind === "stop" ? "stop" : "info";
      return `<div class="row" style="grid-template-columns:90px 1fr auto"><div><span class="tag ${tg}">${x.kind.toUpperCase()}</span><div class="t" style="margin-top:4px">${t ? new Date(t * 1000).toLocaleDateString() + " " + clock(t) : ""}</div></div>
        <div><div class="ttl">${esc(x.title)} <span style="color:var(--dim);font-weight:400">· vault ${short(x.vault)}</span></div><div class="m">${esc(x.detail)}${x.memo ? ` · “${esc(x.memo)}”` : ""}</div>
        ${x.decisionHash ? `<div class="hash">decision ${x.decisionHash}</div>` : ""}</div>
        <div style="text-align:right">${x.pnlDelta !== undefined ? `<div class="num ${x.pnlDelta >= 0 ? "pnl-pos" : "pnl-neg"}">${sig(x.pnlDelta)}</div>` : ""}<a href="${explorerTx(d, x.tx)}" target="_blank">tx ↗</a></div></div>`;
    }).join("");
  })().catch((e) => { $("#pcount", root).textContent = String(e?.message ?? e); });
}
