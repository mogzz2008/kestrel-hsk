import type { Address } from "viem";
import { $, ago, clock, esc, fx, sig, short, toast, tween } from "../ui/dom";
import { gauge, lineChart, spark, type Mark, type Pt } from "../ui/charts";
import { deploymentFor, pubFor, pubMain, sessionAccount, sessionWallet, mainnetDeployment, myVaultKey } from "../app";
import { explorerAddr, explorerTx, TESTNET } from "../core/chains";
import { KestrelAgent, type AgentState, type LogEvent, type TickResult } from "../core/engine";
import { aproReference, cexReference, readPools } from "../core/market";
import { interpret } from "../core/copilot";
import { applyPatch, llmInterpret, loadLlm, saveLlm } from "../core/llm";
import { blockTimes, vaultHistory, type VaultEvent } from "../core/history";
import type { Decision } from "../core/strategy";

const TAG: Record<string, string> = { hold: "hold", buy: "buy", sell: "sell", arb: "arb", trip: "stop" };

export function renderTerminal(root: HTMLElement, q: URLSearchParams) {
  const chainId = Number(q.get("chain") ?? 177);
  const d = deploymentFor(chainId);
  const pub = pubFor(d);
  const vault = (q.get("vault") ?? localStorage.getItem(myVaultKey(chainId)) ?? d.demoVault ?? TESTNET.demoVault) as Address;
  const isDemo = vault.toLowerCase() === (d.demoVault ?? TESTNET.demoVault ?? "").toLowerCase();
  const session = sessionAccount(d.chain.id);
  let live = false; // decided after reading the vault's agent

  root.innerHTML = `
  <section class="hero">
    <div>
      <h1>An AI trading agent for HSKSwap that <em>can't break its own rules.</em></h1>
      <p>Kestrel watches every HSKSwap fee tier and the off-chain market, takes <b>atomic arbitrage</b> that can only end in profit,
      trades spreads with stop-loss and take-profit, and does it all from a vault <b>you</b> own. Position size, slippage, exposure,
      daily loss and a drawdown circuit breaker are enforced <b>on-chain</b>, so neither a bug nor a jailbroken prompt can exceed them.</p>
      <p class="netline">${chainId === 177
        ? `<span class="tag buy">HSK MAINNET</span> live vault <a class="num" target="_blank" href="${explorerAddr(d, vault)}">${short(vault)}</a> · real funds on HSK Chain (chain 177)`
        : `<span class="tag info">TESTNET SANDBOX</span> <a href="#/terminal?chain=177">← back to the mainnet vault</a>`}</p>
      <div class="cta">
        <a class="btn" href="#/launch">Launch your own agent →</a>
        <a class="btn ghost" href="#/proof">See every trade on-chain</a>
        <a class="btn ghost" href="#/how">How it works</a>
      </div>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="l">Vault NAV</div><div class="v" id="k-nav">—</div><div class="s" id="k-nav-s">USDT, valued at pool TWAP</div></div>
      <div class="kpi"><div class="l">P&amp;L since deposit</div><div class="v" id="k-pnl">—</div><div class="s" id="k-pnl-s">on-chain netDeposits vs NAV</div></div>
      <div class="kpi"><div class="l">Arbitrage locked in</div><div class="v up" id="k-arb">—</div><div class="s" id="k-arb-s">atomic, revert-if-unprofitable</div></div>
      <div class="kpi"><div class="l">Trades on-chain</div><div class="v" id="k-trades">—</div><div class="s" id="k-trades-s">every one carries its decision hash</div></div>
    </div>
  </section>

  <div class="grid term">
    <div class="stack col-l">
      <div class="card"><div class="radar"></div><h3>Market radar · ${d.label}<span class="r" id="m-upd"></span></h3>
        <div class="pools" id="pools"></div>
        <div id="gauge"></div>
        <div class="sig" id="arbsig"></div>
      </div>
      <div class="card"><h3>Mainnet signal · live data<span class="r"><span class="tag info">HSK Chain 177</span></span></h3>
        <div class="sig" id="mainsig"><div><small>HSKSwap WHSK/USDT</small><b>…</b></div><div><small>Gate.io HSK/USDT</small><b>…</b></div><div><small>APRO HSK/USD</small><b>…</b></div></div>
        <div id="mainspark" style="margin-top:10px"></div>
        <div class="note" style="margin-top:10px" id="mainnote">Real mainnet prices, read every 6 s: HSKSwap pool, Gate.io mid and the on-chain APRO HSK/USD oracle. The agent trades the spread only when it clears the entry threshold (80 bps on balanced, above the ~0.6% round-trip pool fee) and Gate.io agrees with APRO within 3%.</div>
      </div>
      <div class="card"><h3>On-chain mandate<span class="r" id="v-state"></span></h3><div class="bars" id="bars"></div></div>
    </div>

    <div class="stack col-c">
      <div class="card"><h3>NAV &amp; HSK price<span class="r legend"><span><i style="background:#ff7a1a"></i>NAV (USDT)</span><span><i style="background:#a78bfa"></i>arb</span><span><i style="background:#ffb347"></i>trade</span></span></h3>
        <div id="chart"></div></div>
      <div class="grid" style="grid-template-columns:1fr 1fr;gap:18px">
        <div class="card"><h3>Positions</h3><div id="positions"></div></div>
        <div class="card"><h3>Vault</h3><div id="vaultinfo" style="font-size:13px;line-height:1.9"></div></div>
      </div>
      <div class="card"><h3>Trade tape · read from chain events<span class="r"><a href="${explorerAddr(d, vault)}" target="_blank">explorer ↗</a></span></h3><div class="tape" id="tape"></div></div>
    </div>

    <div class="stack col-r">
      <div class="card"><h3>Copilot<span class="r" id="modepill"></span></h3>
        <div class="chat">
          <div class="msgs" id="msgs"></div>
          <div class="chips" id="chips"></div>
          <form class="inrow" id="chatform"><input type="text" id="chatin" placeholder="Ask Kestrel… e.g. “stop loss 3%”" autocomplete="off"/><button class="btn">Send</button></form>
        </div>
      </div>
      <div class="card"><h3>Decision stream<span class="r" id="nexttick"></span></h3><div class="stream" id="stream"></div></div>
    </div>
  </div>`;

  // ---------------------------------------------------------------- state
  const storeKey = `kestrel.agent.${d.chain.id}.${vault}`;
  const store = {
    load: () => { try { return JSON.parse(localStorage.getItem(storeKey) ?? "null") ?? undefined; } catch { return undefined; } },
    save: (s: AgentState) => localStorage.setItem(storeKey, JSON.stringify(s)),
  };
  const logs: LogEvent[] = [];
  let last: TickResult | null = null;
  let history: VaultEvent[] = [];
  let times = new Map<bigint, number>();
  const mainPts: number[] = [];
  let mainSnap = { dex: 0, cex: 0 };
  const timers: number[] = [];
  let alive = true;

  const agent = new KestrelAgent(pub, null, d, vault, store, onLog, chainId === 177 ? "cex" : "ema");

  function onLog(e: LogEvent) {
    logs.unshift(e);
    if (logs.length > 60) logs.pop();
    renderStream();
    if (e.kind === "tx" && e.tx) toast(`⚡ ${esc(e.text)} · <a href="${explorerTx(d, e.tx)}" target="_blank">tx ↗</a>`);
    if (e.kind === "blocked") toast(`🛡️ ${esc(e.text)}`);
  }

  // ---------------------------------------------------------------- chat
  const msgs = $("#msgs", root);
  const say = (who: "me" | "bot", text: string) => {
    const m = document.createElement("div");
    m.className = `msg ${who}`;
    m.innerHTML = who === "bot" ? `<div class="who">KESTREL</div>${esc(text)}` : esc(text);
    msgs.appendChild(m);
    msgs.scrollTop = msgs.scrollHeight;
  };
  const chips = ["How are we doing?", "Why did you trade?", "Be more conservative", "Set stop loss to 3%", "Max trade 10%", "Trade every 30 seconds", "Show limits", "Pause"];
  $("#chips", root).innerHTML = chips.map((c) => `<span class="chip">${c}</span>`).join("");
  $("#chips", root).addEventListener("click", (e) => { const t = (e.target as HTMLElement).closest(".chip"); if (t) ask(t.textContent!); });
  {
    // Hide the hint as soon as the box is focused so it never sits behind typed text (some renderers repaint it late).
    const ci = $("#chatin", root) as HTMLInputElement; const hint = ci.placeholder;
    ci.addEventListener("focus", () => { ci.placeholder = ""; });
    ci.addEventListener("blur", () => { if (!ci.value) ci.placeholder = hint; });
  }
  $("#chatform", root).addEventListener("submit", (e) => { e.preventDefault(); const i = $("#chatin", root) as HTMLInputElement; if (i.value.trim()) ask(i.value.trim()); i.value = ""; });

  function answer(kind: string): string {
    const v = last?.vault, s = agent.state.settings, dec = agent.state.lastDecision?.decision;
    if (!v) return "Still reading the vault from chain…";
    const pnl = v.nav - netDeposits();
    const arbSum = history.filter((h) => h.kind === "arb").reduce((a, h) => a + (h.pnlDelta ?? 0), 0);
    switch (kind) {
      case "pnl": return `NAV is ${fx(v.nav)} USDT. P&L since deposit: ${sig(pnl)} USDT (${sig((pnl / Math.max(1e-9, netDeposits())) * 100, 2)}%).\nArbitrage locked in: +${fx(arbSum)} USDT over ${history.filter((h) => h.kind === "arb").length} atomic loops. Drawdown room to the on-chain floor: ${fx(v.nav - v.floor)} USDT.`;
      case "positions": return `Holding ${fx(v.assetBal, 5)} HSK (≈${fx(v.assetValue)} USDT, ${fx((v.assetValue / v.nav) * 100, 1)}% of NAV) and ${fx(v.baseBal)} USDT.\nAverage cost ${agent.state.position.avgCost ? agent.state.position.avgCost.toPrecision(5) : "—"} USDT; stop-loss ${s.stopLossPct}%, take-profit ${s.takeProfitPct}%.`;
      case "why": return dec ? `${dec.kind.toUpperCase()}: ${dec.reasons.join(" ")}\nChecks: ${dec.checks.map((c) => `${c.pass ? "✓" : "✗"} ${c.rule}`).join(" · ")}\nDecision hash ${agent.state.lastDecision!.hash.slice(0, 18)}… is written into the trade's on-chain event.` : "No decision yet.";
      case "limits": return `On-chain mandate (the agent cannot exceed these, even if I'm told to):\n• max ${v.mandate.maxTradeBps / 100}% of NAV per trade\n• max ${v.mandate.maxSlippageBps / 100}% slippage vs pool TWAP\n• stop-loss breaker at −${v.mandate.stopLossBps / 100}% from the high-water mark (floor ${fx(v.floor)} USDT)\n• HSK ≤ ${v.mandate.maxAssetBps / 100}% of NAV · ${v.mandate.maxTradesPerDay} trades/day · ${v.mandate.cooldown}s cooldown\nMy own settings sit inside that: ${s.risk}, trade ≤${s.maxTradePct.toFixed(1)}%, SL ${s.stopLossPct}%, TP ${s.takeProfitPct}%, every ${s.intervalSec}s.`;
      case "status": return `${s.paused ? "Paused." : "Running."} ${live ? "Live: I sign trades with this browser's session key." : "Watching: decisions are computed live in your browser; trades on this vault come from its own agent."} Next check in ${s.intervalSec}s.`;
      default: return "";
    }
  }

  async function ask(text: string) {
    say("me", text);
    const typing = document.createElement("div");
    typing.className = "msg bot"; typing.innerHTML = `<div class="typing"><span></span><span></span><span></span></div>`;
    msgs.appendChild(typing); msgs.scrollTop = msgs.scrollHeight;
    await new Promise((r) => setTimeout(r, 450));
    typing.remove();
    const maxPct = (last?.vault.mandate.maxTradeBps ?? 2500) / 100;
    const cmd = text.trim().match(/^\/llm\s*(.*)$/i);
    if (cmd) {
      const parts = cmd[1].trim().split(/\s+/).filter(Boolean);
      if (!parts.length || parts[0] === "off") { saveLlm(null); say("bot", "LLM off. I'm back to the built-in deterministic copilot."); return; }
      const [url, model, key = ""] = parts;
      saveLlm({ url, model, key });
      say("bot", `LLM on: ${model} at ${url}. Your key stays in this browser. I can only propose settings; clamps and the on-chain mandate still apply. Type /llm off to stop.`);
      return;
    }
    const llm = loadLlm();
    if (llm) {
      try {
        const ctx = { nav: last?.vault.nav, mandate: last?.vault.mandate, live, lastDecision: logs.find((e) => e.kind === "decision")?.decision?.reasons?.[0] };
        const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 15000);
        const lr = await llmInterpret(llm, text, agent.state.settings, ctx, ctl.signal); clearTimeout(to);
        const { settings, changed } = applyPatch(agent.state.settings, lr.patch, maxPct);
        if (changed.length) { agent.setSettings(settings, maxPct); schedule(1500); }
        say("bot", `${lr.reply || "Done."}${changed.length ? `\n✓ ${changed.join(" · ")}` : ""}${lr.ask ? `\n${answer(lr.ask)}` : ""}\n(${llm.model} · clamped by the mandate)`);
        return;
      } catch (e: any) { console.warn("llm", e); say("bot", `LLM unavailable (${e?.message ?? String(e)}). Using the built-in copilot.`); }
    }
    const r = interpret(text, agent.state.settings, last?.vault.nav ?? 0, maxPct);
    if (r.changed.length) {
      const wasPaused = agent.state.settings.paused;
      agent.setSettings(r.settings, maxPct);
      let extra = "";
      if (r.settings.paused && !wasPaused && live) extra = "\nThe agent stops signing. For a hard stop, the session key can also pause the vault on-chain from Launch.";
      if (!live) extra = "\n(This is the public demo vault, so the change applies to the live simulation in your browser. Launch your own agent to trade with it.)";
      say("bot", r.reply + extra);
      schedule(1500);
    } else if (r.ask && r.ask !== "help") say("bot", answer(r.ask));
    else say("bot", r.reply);
  }

  // ---------------------------------------------------------------- render
  function netDeposits() { return last?.vault ? Number((last.vault as any).raw.netDeposits) / 10 ** d.base.decimals : 0; }

  function renderStream() {
    const el = $("#stream", root); if (!el) return;
    el.innerHTML = logs.slice(0, 25).map((e) => {
      if (e.kind === "decision" && e.decision) {
        const dd = e.decision as Decision;
        return `<div class="dec"><div class="hd"><span class="tag ${TAG[dd.kind]}">${dd.kind.toUpperCase()}</span><span>${esc(dd.reasons[0] ?? "")}</span><span class="t">${clock(e.t)}</span></div>
          <div class="checks">${dd.checks.map((c) => `<span class="ck ${c.pass ? "" : "no"}">${c.pass ? "✓" : "✗"} ${esc(c.rule)}: ${esc(c.detail)}</span>`).join("")}</div>
          <div class="hash">decision ${e.hash}</div></div>`;
      }
      const tg = e.kind === "tx" ? "buy" : e.kind === "blocked" ? "stop" : "hold";
      return `<div class="dec"><div class="hd"><span class="tag ${tg}">${e.kind.toUpperCase()}</span><span>${esc(e.text)}</span><span class="t">${clock(e.t)}</span></div>${e.tx ? `<div class="hash"><a href="${explorerTx(d, e.tx)}" target="_blank">${e.tx}</a></div>` : ""}</div>`;
    }).join("");
  }

  function renderTick(r: TickResult) {
    const v = r.vault, m = r.market;
    const sorted = [...r.pools].sort((a, b) => a.price - b.price);
    $("#pools", root).innerHTML = r.pools.map((p) => {
      const cls = r.pools.length > 1 ? (p === sorted[0] ? "cheap" : p === sorted[sorted.length - 1] ? "rich" : "") : "";
      return `<div class="pool ${cls}"><div><div class="fee">WHSK/USDT · ${p.fee / 10000}% pool</div><div class="m" style="font-size:11px;color:var(--dim)">liq ${(Number(p.liquidity) / 1e18).toFixed(0)}</div></div>
        <div style="text-align:right"><div class="px">${p.price.toPrecision(6)}</div>${cls ? `<span class="tag ${cls === "cheap" ? "buy" : "sell"}">${cls === "cheap" ? "BUY HERE" : "SELL HERE"}</span>` : ""}</div></div>`;
    }).join("");
    const gap = m.arb?.gapBps ?? (sorted.length > 1 ? ((sorted[sorted.length - 1].price - sorted[0].price) / sorted[0].price) * 1e4 : 0);
    $("#gauge", root).innerHTML = gauge(gap, 5000, "fee-tier gap", (x) => `${(x / 100).toFixed(2)}%`);
    $("#arbsig", root).innerHTML = m.arb
      ? `<div><small>best loop size</small><b>${m.arb.baseIn.toPrecision(4)} USDT</b></div><div><small>quoted profit</small><b class="up">+${m.arb.profit.toPrecision(4)} (${m.arb.profitBps} bps)</b></div>`
      : `<div><small>best loop</small><b>—</b></div><div><small>gas / tx</small><b>${m.gasCostBase.toPrecision(3)} USDT</b></div>`;
    $("#m-upd", root).textContent = `block time ${clock(m.now)}`;

    tween($("#k-nav", root), v.nav, (x) => x.toFixed(4));
    const pnl = v.nav - netDeposits();
    const kp = $("#k-pnl", root); kp.className = `v ${pnl >= 0 ? "up" : "down"}`;
    tween(kp, pnl, (x) => (x >= 0 ? "+" : "") + x.toFixed(4));
    $("#k-pnl-s", root).textContent = `${sig((pnl / Math.max(1e-9, netDeposits())) * 100, 2)}% on ${fx(netDeposits(), 3)} USDT deposited`;

    const ddPct = v.hwm > 0 ? ((v.hwm - v.nav) / v.hwm) * 100 : 0;
    const dayLossPct = v.dayStartNav && v.dayStartNav > 0 ? Math.max(0, ((v.dayStartNav - v.nav) / v.dayStartNav) * 100) : 0;
    const bar = (label: string, val: string, frac: number) => {
      const f = Math.max(0, Math.min(1, frac));
      return `<div class="bar ${f > 0.85 ? "crit" : f > 0.6 ? "warn" : ""}"><div class="top"><span>${label}</span><b>${val}</b></div><div class="tr"><div class="fl" style="width:${(f * 100).toFixed(1)}%"></div></div></div>`;
    };
    $("#bars", root).innerHTML = [
      bar("HSK exposure vs cap", `${((v.assetValue / Math.max(v.nav, 1e-9)) * 100).toFixed(1)}% / ${v.mandate.maxAssetBps / 100}%`, v.assetValue / Math.max(v.nav, 1e-9) / (v.mandate.maxAssetBps / 1e4)),
      ...(v.mandate.dailyLossBps ? [bar("Daily loss vs limit", `${dayLossPct.toFixed(2)}% / ${v.mandate.dailyLossBps / 100}%`, dayLossPct / (v.mandate.dailyLossBps / 100))] : []),
      bar("Drawdown vs stop-loss breaker", `${ddPct.toFixed(2)}% / ${v.mandate.stopLossBps / 100}%`, ddPct / (v.mandate.stopLossBps / 100)),
      bar("Trades today", `${v.tradesToday} / ${v.mandate.maxTradesPerDay}`, v.tradesToday / v.mandate.maxTradesPerDay),
      bar("Per-trade cap (agent setting / vault max)", `${agent.state.settings.maxTradePct.toFixed(1)}% / ${v.mandate.maxTradeBps / 100}%`, agent.state.settings.maxTradePct / (v.mandate.maxTradeBps / 100)),
      bar("Max slippage vs TWAP", `${v.mandate.maxSlippageBps / 100}%`, v.mandate.maxSlippageBps / 2000),
    ].join("") + `<div class="note" style="margin-top:4px">Stop floor <b class="num">${fx(v.floor)}</b> USDT · high-water mark <b class="num">${fx(v.hwm)}</b>. If NAV dips below the floor, <b>anyone</b> can call <code>triggerStopLoss()</code>: the agent is locked out and the vault unwinds to USDT at a TWAP-guarded price.</div>`;
    $("#v-state", root).innerHTML = v.tripped ? `<span class="tag stop">TRIPPED</span>` : v.paused ? `<span class="tag sell">PAUSED</span>` : `<span class="tag buy">ARMED</span>`;

    const px = r.pools.find((p) => p.fee === d.refFee)?.price ?? r.pools[0].price;
    const pos = agent.state.position;
    const ret = pos.avgCost ? (px / pos.avgCost - 1) * 100 : 0;
    $("#positions", root).innerHTML = `
      <div class="row" style="grid-template-columns:1fr auto"><div><div class="ttl">HSK</div><div class="m">${fx(v.assetBal, 5)} · avg ${pos.avgCost ? pos.avgCost.toPrecision(5) : "—"}</div></div>
        <div style="text-align:right"><div class="ttl">${fx(v.assetValue)} USDT</div><div class="m ${ret >= 0 ? "pnl-pos" : "pnl-neg"}">${sig(ret, 2)}% unrealized</div></div></div>
      <div class="row" style="grid-template-columns:1fr auto;margin-top:8px"><div><div class="ttl">USDT</div><div class="m">${chainId === 177 ? "cash to buy dips" : "cash for arbitrage"}</div></div><div class="ttl">${fx(v.baseBal)}</div></div>
      <div class="m" style="margin-top:10px;color:var(--muted);font-size:12px">SL ${agent.state.settings.stopLossPct}% · TP ${agent.state.settings.takeProfitPct}% · ${agent.state.settings.risk}</div>`;
    $("#vaultinfo", root).innerHTML = `
      Vault <a href="${explorerAddr(d, vault)}" target="_blank" class="num">${short(vault)}</a> ${isDemo ? '<span class="tag info">PUBLIC DEMO</span>' : ""}<br/>
      Owner <span class="num">${short(v["raw" as keyof typeof v] ? (v as any).raw.owner : "")}</span><br/>
      Agent key <span class="num">${short((v as any).raw.agent)}</span> · until ${new Date(v.agentExpiry * 1000).toISOString().slice(0, 10)}<br/>
      Network <b>${d.label}</b> (chain ${d.chain.id})`;
    renderChart(r);
  }

  function renderChart(r?: TickResult) {
    const pts: Pt[] = [];
    const marks: Mark[] = [];
    for (const h of history) {
      const t = times.get(h.block); if (!t || h.navAfter === undefined) continue;
      pts.push({ t, v: h.navAfter });
      if (h.kind === "arb" || h.kind === "trade" || h.kind === "stop") marks.push({ t, v: h.navAfter, kind: h.kind, label: `${h.title} ${h.detail}` });
    }
    for (const p of agent.state.navHistory.slice(-200)) pts.push({ t: p.t, v: p.nav });
    if (r) pts.push({ t: r.market.now, v: r.vault.nav });
    $("#chart", root).innerHTML = lineChart([{ pts, color: "#ff7a1a", fill: true }], marks, { fmt: (v) => v.toFixed(3) });
  }

  function renderHistory() {
    const trades = history.filter((h) => h.kind === "trade" || h.kind === "arb" || h.kind === "stop");
    const arbs = history.filter((h) => h.kind === "arb");
    tween($("#k-arb", root), arbs.reduce((a, h) => a + (h.pnlDelta ?? 0), 0), (x) => "+" + x.toFixed(4));
    $("#k-arb-s", root).textContent = chainId === 177 && !arbs.length ? "mainnet has one HSKSwap pool, so it trades the CEX spread" : `${arbs.length} atomic loops, 0 can lose USDT`;
    tween($("#k-trades", root), trades.length, (x) => String(Math.round(x)));
    const lastT = trades.length ? times.get(trades[trades.length - 1].block) : undefined;
    $("#k-trades-s", root).textContent = lastT ? `last ${ago(lastT)} · each with a decision hash` : "every one carries its decision hash";
    const tape = $("#tape", root);
    const prev = Number(tape.dataset.n ?? 0);
    const rows = [...history].reverse().slice(0, 40);
    tape.innerHTML = rows.map((h, i) => {
      const t = times.get(h.block);
      const tg = h.kind === "trade" ? (h.title.startsWith("BUY") ? "buy" : "sell") : h.kind === "arb" ? "arb" : h.kind === "stop" ? "stop" : "info";
      return `<div class="row ${i < history.length - prev ? "new" : ""}"><div><span class="tag ${tg}">${h.kind.toUpperCase()}</span><div class="t" style="margin-top:4px">${t ? clock(t) : ""}</div></div>
        <div><div class="ttl">${esc(h.title)}</div><div class="m">${esc(h.detail)}${h.memo ? ` · “${esc(h.memo)}”` : ""}</div></div>
        <div style="text-align:right">${h.pnlDelta !== undefined ? `<div class="num ${h.pnlDelta >= 0 ? "pnl-pos" : "pnl-neg"}">${sig(h.pnlDelta)}</div>` : ""}<a href="${explorerTx(d, h.tx)}" target="_blank">tx ↗</a></div></div>`;
    }).join("") || `<div class="m">No trades yet.</div>`;
    tape.dataset.n = String(history.length);
  }

  // ---------------------------------------------------------------- loops
  let nextAt = 0;
  async function tick() {
    if (!alive) return;
    const r = await agent.tick();
    if (r) { last = r; renderTick(r); }
    schedule(Math.max(live ? agent.state.settings.intervalSec : 15, 10) * 1000);
  }
  let tickTimer = 0;
  function schedule(ms: number) { clearTimeout(tickTimer); nextAt = Date.now() + ms; tickTimer = window.setTimeout(tick, ms); }

  async function loadHistory() {
    try {
      history = await vaultHistory(pub, d, [vault]);
      const missing = history.map((h) => h.block).filter((b) => !times.has(b));
      if (missing.length) { const nt = await blockTimes(pub, missing); nt.forEach((v, k) => times.set(k, v)); }
      renderHistory(); renderChart(last ?? undefined);
    } catch (e) { console.warn(e); }
  }

  let apro = 0;
  async function mainnet() {
    try {
      const md = mainnetDeployment();
      const [pools, ref, ap] = await Promise.all([readPools(pubMain, md), cexReference(), aproReference(pubMain)]);
      apro = ap?.price ?? 0;
      const dex = pools[0].price; const cex = ref?.price ?? 0;
      mainSnap = { dex, cex };
      mainPts.push(dex); if (mainPts.length > 120) mainPts.shift();
      const spread = cex ? ((cex - dex) / cex) * 1e4 : 0;
      $("#mainsig", root).innerHTML = `<div><small>HSKSwap WHSK/USDT (0.3%)</small><b>${dex.toPrecision(5)}</b></div><div><small>Gate.io HSK/USDT mid</small><b>${cex ? cex.toPrecision(5) : "—"}</b></div><div><small>APRO HSK/USD oracle</small><b>${apro ? apro.toPrecision(4) : "—"}</b></div>
        <div><small>DEX vs CEX spread</small><b class="${spread >= 0 ? "up" : "down"}">${spread >= 0 ? "+" : ""}${spread.toFixed(0)} bps</b></div>
        <div><small>engine would</small><b>${Math.abs(spread) >= agent.state.settings.spreadEntryBps ? (spread > 0 ? '<span class="tag buy">BUY DEX</span>' : '<span class="tag sell">SELL DEX</span>') : '<span class="tag hold">HOLD</span>'}</b></div>`;
      $("#mainspark", root).innerHTML = spark(mainPts, "#ffb347", 290, 36);
      const tk = $("#ticker"); if (tk) {
        const items = `<span>HSK mainnet DEX <b>${dex.toPrecision(5)}</b></span><span>Gate.io <b>${cex ? cex.toPrecision(5) : "—"}</b></span><span>spread <b class="${spread >= 0 ? "up" : "down"}">${spread.toFixed(0)} bps</b></span>` +
          (last ? (chainId === 133 ? `<span>testnet fee-tier gap <b>${((last.market.arb?.gapBps ?? 0) / 100).toFixed(2)}%</b></span><span>sandbox NAV <b>${last.vault.nav.toFixed(4)}</b></span>` : `<span>mainnet vault NAV <b>${last.vault.nav.toFixed(4)} USDT</b></span>`) : "") + (apro ? `<span>APRO HSK/USD <b>${apro.toPrecision(4)}</b></span>` : "") +
          `<span>HSK Chain mainnet <b>177</b> · testnet <b>133</b></span><span>agent <b>${live ? "LIVE" : "WATCHING"}</b></span>`;
        tk.innerHTML = items + items + items + items;
      }
    } catch (e) { console.warn(e); }
  }

  (async () => {
    // live mode only if this browser's session key IS the vault's agent
    try {
      const raw: any = await (agent as any).readVault();
      live = raw.raw.agent.toLowerCase() === session.address.toLowerCase();
    } catch { live = false; }
    if (live) agent.wallet = sessionWallet(d) as any;
    $("#modepill", root).innerHTML = live ? `<span class="tag buy">LIVE · session key ${short(session.address)}</span>` : `<span class="tag info">WATCH MODE</span>`;
    say("bot", live
      ? `I'm live on your vault ${short(vault)}. I sign with this browser's session key, which can only trade inside your on-chain mandate. Tell me how to trade: risk, stop-loss, size, frequency.`
      : `This is Kestrel's public demo vault on ${d.label}. Its agent trades for real (see the tape). I'm running the same decision engine live in your browser so you can watch it think, and I'll answer questions. Try “how are we doing?” or “be more aggressive”.`);
    tick(); loadHistory(); mainnet();
  })();
  timers.push(window.setInterval(loadHistory, 20_000));
  timers.push(window.setInterval(mainnet, 6_000));
  timers.push(window.setInterval(() => { const n = $("#nexttick", root); if (n) n.textContent = `next check in ${Math.max(0, Math.round((nextAt - Date.now()) / 1000))}s`; }, 1000));
  void mainSnap;

  return () => { alive = false; clearTimeout(tickTimer); timers.forEach(clearInterval); };
}
