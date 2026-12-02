import type { Address } from "viem";
import { $, clock, esc, short, sig } from "../ui/dom";
import { deploymentFor, pubFor } from "../app";
import { explorerAddr, explorerTx } from "../core/chains";
import { blockTimes, factoryVaults, vaultHistory } from "../core/history";

export function renderProof(root: HTMLElement, q: URLSearchParams) {
  const chainId = Number(q.get("chain") ?? 177);
  const d = deploymentFor(chainId);
  const pubC = pubFor(d);
  root.innerHTML = `
    <section class="hero" style="grid-template-columns:1fr"><div>
      <h1>Every trade, <em>on-chain</em>.</h1>
      <p>Nothing here comes from a server. This page reads the Kestrel factory and every vault it created straight from ${d.label} logs.
      Each trade event carries the <b>keccak256 hash</b> of the agent's full decision record (prices, thresholds, every risk check), written before the trade could happen,
      plus a human-readable memo. Arbitrage events show the USDT the vault ended with versus what it started with.</p>
      <p style="font-size:13px">${chainId === 177 ? '<span class="tag buy">HSK MAINNET</span>' : '<span class="tag info">HSK TESTNET</span>'}
        Factory <a class="num" target="_blank" href="${explorerAddr(d, d.kestrelFactory!)}">${short(d.kestrelFactory!)}</a>${chainId === 177 ? ' · <a target="_blank" href="https://repo.sourcify.dev/177/0x0e5c3b45E5B230f26C7096109FCC925773e1035e">Sourcify exact match</a>' : ""}
        ${chainId === 177 ? "" : '· <a href="#/proof?chain=177">← mainnet</a>'}</p>
    </div></section>
    <div class="kpis kpis4" id="pk"></div>
    <div class="card"><h3>All vault events<span class="r" id="pcount">loading…</span></h3><div class="tape" style="max-height:none" id="plist"></div></div>${chainId === 177 ? '<p class="note" style="margin-top:10px">Earlier arbitrage runs on chain 133: <a href="#/proof?chain=133">open that history →</a></p>' : ""}`;

  const load = () => (async () => {
    $("#pcount", root).textContent = "loading…";
    const vs = await factoryVaults(pubC, d);
    const list = vs.map((v) => v.vault) as Address[];
    const h = await vaultHistory(pubC, d, list);
    const times = await blockTimes(pubC, h.map((x) => x.block)).catch(() => new Map<bigint, number>());
    const arbs = h.filter((x) => x.kind === "arb"), trades = h.filter((x) => x.kind === "trade"), stops = h.filter((x) => x.kind === "stop");
    const kpi = (l: string, v: string, s: string, cls = "") => `<div class="kpi"><div class="l">${l}</div><div class="v ${cls}">${v}</div><div class="s">${s}</div></div>`;
    $("#pk", root).innerHTML = kpi("Vaults", String(list.length), "created through the factory") +
      kpi("Atomic arbitrage", String(arbs.length), chainId === 177 && !arbs.length ? "needs a 2nd HSKSwap WHSK/USDT pool; mainnet has one" : `+${arbs.reduce((a, x) => a + (x.pnlDelta ?? 0), 0).toFixed(4)} USDT locked in`, "up") +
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
  })().catch((e) => {
    // never dump a raw RPC error on the page: say what happened and offer a retry
    console.warn("proof load failed", e);
    $("#pcount", root).textContent = "RPC busy";
    $("#plist", root).innerHTML = `<div class="row" style="grid-template-columns:1fr auto"><div><div class="ttl">The ${esc(d.label)} public RPC is busy right now, so the chain logs didn't load.</div>
      <div class="m">Nothing is wrong with the vaults; the history is on-chain. Try again in a few seconds, or open the factory on the explorer.</div></div>
      <div style="text-align:right"><button class="btn" id="pretry">Retry</button> <a class="btn ghost" target="_blank" href="${explorerAddr(d, d.kestrelFactory!)}">Explorer ↗</a></div></div>`;
    $("#pretry", root).addEventListener("click", load);
  });
  load();
}
