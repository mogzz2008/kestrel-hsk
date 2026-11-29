import { type Address, decodeEventLog, formatEther, parseEther, maxUint256, parseUnits } from "viem";
import { $, esc, short, toast } from "../ui/dom";
import { confirmTx, connect, deploymentFor, myVaultKey, pubFor, sessionAccount, wallet, writeBuffered } from "../app";
import { explorerAddr, explorerTx } from "../core/chains";
import { factoryAbi, vaultAbi } from "../core/generated";
import { erc20Abi } from "../core/abis";
import { walletErr } from "../core/tx";

interface Field { k: string; label: string; min: number; max: number; step: number; val: number; unit: string; bps?: boolean }

const FIELDS: Field[] = [
  { k: "maxTradeBps", label: "Max per trade", min: 1, max: 50, step: 1, val: 20, unit: "% of NAV", bps: true },
  { k: "stopLossBps", label: "Stop-loss breaker (drawdown)", min: 1, max: 50, step: 0.5, val: 10, unit: "%", bps: true },
  { k: "dailyLossBps", label: "Daily loss limit", min: 0.5, max: 30, step: 0.5, val: 5, unit: "%", bps: true },
  { k: "maxAssetBps", label: "Max HSK exposure", min: 5, max: 100, step: 5, val: 70, unit: "% of NAV", bps: true },
  { k: "maxSlippageBps", label: "Max slippage vs TWAP", min: 0.1, max: 5, step: 0.1, val: 1.5, unit: "%", bps: true },
  { k: "maxTradesPerDay", label: "Trades per day", min: 1, max: 500, step: 1, val: 200, unit: "" },
  { k: "cooldown", label: "Cooldown between directional trades", min: 0, max: 3600, step: 5, val: 30, unit: "s" },
  { k: "twapWindow", label: "TWAP window", min: 0, max: 3600, step: 30, val: 300, unit: "s" },
];

export function renderLaunch(root: HTMLElement, q: URLSearchParams) {
  const chainId = Number(q.get("chain") ?? 133);
  const d = deploymentFor(chainId);
  const pub = pubFor(d);
  const session = sessionAccount(chainId);
  // ?agent=0x… hands the agent role to a headless agent key (e.g. the always-on server agent) instead of this browser's key.
  const extAgent = /^0x[0-9a-fA-F]{40}$/.test(q.get("agent") ?? "") ? (q.get("agent") as Address) : null;
  const agentAddr = (extAgent ?? session.address) as Address;
  let vault = localStorage.getItem(myVaultKey(chainId)) as Address | null;

  root.innerHTML = `
    <section class="hero" style="grid-template-columns:1fr"><div>
      <h1>Launch <em>your own</em> Kestrel agent</h1>
      <p>Five steps, all on ${d.label}. Your money sits in a vault only your wallet controls. The agent gets a <b>session key</b> that lives in this browser:
      it can trade inside your mandate and nothing else. No withdrawals, no mandate changes, and it expires.</p>
      ${chainId === 133 ? `<p style="font-size:13px">Need test HSK? <a href="https://faucet.hsk.xyz" target="_blank">HSK testnet faucet ↗</a> · Mainnet: <a href="#/launch?chain=177">switch to HSK Chain mainnet</a> (needs the mainnet factory from <a href="#/deploy">Deploy</a>).</p>` : `<p style="font-size:13px">Mainnet. Real money: start small. <a href="#/launch?chain=133">Use testnet instead</a>.</p>`}
    </div></section>
    <div class="steps">
      <div class="step" id="s1"><div class="n">1</div><div class="card"><h4>Connect your wallet</h4><p>MetaMask or any browser wallet. We add ${d.chain.name} (chain ${d.chain.id}) for you.</p>
        <button class="btn" id="b-connect">Connect wallet</button> <span id="w-info" class="num" style="margin-left:10px;color:var(--muted)"></span></div></div>
      <div class="step" id="s2"><div class="n">2</div><div class="card"><h4>Your agent's session key</h4>
        <p>Generated in this browser and stored only here. It becomes the vault's <b>agent</b>: trade-only, inside the mandate, until it expires.</p>
        <div class="code">agent address: ${session.address}</div>
        <div class="note warn" style="margin-top:10px">Don't send savings to this address. It only needs a little HSK for gas, which you forward in step 3.</div></div></div>
      <div class="step" id="s3"><div class="n">3</div><div class="card"><h4>Write the mandate and create your vault</h4>
        <p>These limits are stored in the vault contract and checked on every trade. The copilot can tighten the agent's own settings, never loosen these.</p>
        <div class="sliders" id="sliders"></div>
        <div class="sliders" style="margin-top:0">
          <div class="sl"><label>Agent key valid for <b id="v-days">14 days</b></label><input type="range" id="days" min="1" max="90" value="14"/></div>
          <div class="sl"><label>Gas sent to the agent <b id="v-gas">${chainId === 177 ? "1" : "0.005"} HSK</b></label><input type="range" id="gas" min="0" max="${chainId === 177 ? 20 : 0.05}" step="${chainId === 177 ? 0.5 : 0.001}" value="${chainId === 177 ? 1 : 0.005}"/></div>
        </div>
        <button class="btn" id="b-create">Create vault</button> <span id="c-info" style="margin-left:10px"></span></div></div>
      <div class="step" id="s4"><div class="n">4</div><div class="card"><h4>Deposit</h4><p>Deposit HSK (wrapped to WHSK automatically) and/or USDT. The agent keeps some USDT for arbitrage and will rebalance if you only deposit HSK.</p>
        <div class="inrow" style="max-width:560px"><input type="number" id="amt" value="${chainId === 177 ? "20" : "0.02"}" step="any" min="0"/><button class="btn" id="b-dep">Deposit HSK</button></div>
        <div class="inrow" style="max-width:560px;margin-top:8px"><input type="number" id="amtu" placeholder="USDT amount" step="any" min="0"/><button class="btn ghost" id="b-depu">Deposit USDT</button></div>
        <div id="d-info" style="margin-top:8px;color:var(--muted)"></div></div></div>
      <div class="step" id="s5"><div class="n">5</div><div class="card"><h4>Start the agent</h4><p>The agent runs in this tab and signs with the session key. Talk to it in the Terminal: “be conservative”, “stop loss 3%”, “trade every minute”.</p>
        <a class="btn" id="b-start" href="#">Open my live terminal →</a></div></div>
      <div class="card" id="manage" style="margin-top:6px"><h3>Owner controls</h3><div id="m-body" style="color:var(--muted)">Connect your wallet to manage your vault.</div></div>
    </div>`;

  // sliders
  $("#sliders", root).innerHTML = FIELDS.map((f) => `<div class="sl"><label>${f.label} <b id="v-${f.k}">${f.val}${f.unit === "%" || f.unit.startsWith("%") ? "" : " "}${f.unit}</b></label><input type="range" id="f-${f.k}" min="${f.min}" max="${f.max}" step="${f.step}" value="${f.val}"/></div>`).join("");
  FIELDS.forEach((f) => $(`#f-${f.k}`, root).addEventListener("input", (e) => { $(`#v-${f.k}`, root).textContent = `${(e.target as HTMLInputElement).value}${f.unit.startsWith("%") ? "" : " "}${f.unit}`; }));
  $("#days", root).addEventListener("input", (e) => { $("#v-days", root).textContent = `${(e.target as HTMLInputElement).value} days`; });
  $("#gas", root).addEventListener("input", (e) => { $("#v-gas", root).textContent = `${(e.target as HTMLInputElement).value} HSK`; });

  const mark = () => {
    if (!root.isConnected || !$("#s1", root)) return;
    const s = (id: string, done: boolean, active: boolean) => { const el = $(id, root); el.classList.toggle("done", done); el.classList.toggle("active", active && !done); };
    s("#s1", !!wallet.address, !wallet.address); s("#s2", !!wallet.address, false); s("#s3", !!vault, !!wallet.address && !vault);
    s("#s4", false, !!vault); s("#s5", false, !!vault);
    ($("#b-start", root) as HTMLAnchorElement).href = vault ? `#/terminal?chain=${chainId}&vault=${vault}` : "#/launch";
  };
  mark();

  const need = () => { if (!wallet.address) throw new Error("Connect your wallet first (step 1)."); };
  const run = (btn: HTMLButtonElement, f: () => Promise<void>) => async () => {
    btn.disabled = true;
    const label = btn.innerHTML;
    btn.classList.add("busy"); btn.innerHTML = `<span class="spin"></span>Confirming on ${d.chain.name}…`;
    try { await f(); } catch (e: any) { toast(`⚠️ ${esc(walletErr(e))}`, 15000); } finally { btn.disabled = false; btn.classList.remove("busy"); btn.innerHTML = label; mark(); }
  };

  async function refreshOwner() {
    if (!wallet.address || !d.kestrelFactory) return;
    const list = (await pub.readContract({ address: d.kestrelFactory, abi: factoryAbi, functionName: "vaultsOf", args: [wallet.address] })) as Address[];
    if (!vault && list.length) { vault = list[list.length - 1]; localStorage.setItem(myVaultKey(chainId), vault); }
    const bal = await pub.getBalance({ address: wallet.address });
    $("#w-info", root).textContent = `${short(wallet.address)} · ${Number(formatEther(bal)).toFixed(4)} HSK`;
    if (vault) {
      const s: any = await pub.readContract({ address: vault, abi: vaultAbi, functionName: "snapshot" });
      $("#c-info", root).innerHTML = `✓ vault <a href="${explorerAddr(d, vault)}" target="_blank" class="num">${short(vault)}</a>`;
      const agentOk = s.agent.toLowerCase() === agentAddr.toLowerCase();
      $("#m-body", root).innerHTML = `
        <div style="line-height:1.9">Vault <span class="num">${vault}</span><br/>NAV <b class="num">${(Number(s.nav) / 10 ** d.base.decimals).toFixed(4)}</b> USDT ·
        ${(Number(s.assetBalance) / 1e18).toFixed(5)} WHSK · ${(Number(s.baseBalance) / 10 ** d.base.decimals).toFixed(4)} USDT ·
        ${s.tripped ? '<span class="tag stop">TRIPPED</span>' : s.paused ? '<span class="tag sell">PAUSED</span>' : '<span class="tag buy">ARMED</span>'}
        ${agentOk ? "" : `<br/><span class="tag sell">agent is ${short(s.agent)}, not ${extAgent ? short(extAgent) : "this browser's key"}</span>`}</div>
        ${list.length > 1 ? `<div style="margin-top:8px">Your vaults: ${list.map((a) => `<a href="#" class="chip" data-v="${a}" style="${a === vault ? "border-color:var(--accent)" : ""}">${short(a)}</a>`).join(" ")}</div>` : ""}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
          <button class="btn sm ghost" id="o-pause">${s.paused ? "Unpause" : "Pause (kill switch)"}</button>
          <button class="btn sm ${extAgent ? "" : "ghost"}" id="o-agent">${extAgent ? `Make ${short(extAgent)} the agent (+gas)` : "Make this browser the agent (+gas)"}</button>
          <button class="btn sm ghost" id="o-rearm">Re-arm breaker</button>
          <button class="btn sm danger" id="o-wd">Withdraw everything</button>
          <button class="btn sm ghost" id="o-forget">Forget vault in this browser</button>
        </div>`;
      const send = async (functionName: string, args: any[] = [], value?: bigint) => {
        const h = await writeBuffered(d, pub as any, { address: vault!, abi: vaultAbi, functionName, args, value });
        toast(`sent · <a href="${explorerTx(d, h)}" target="_blank">tx ↗</a>`);
        await confirmTx(pub as any, h);
        toast("✓ confirmed"); await refreshOwner();
      };
      const b = (id: string) => $(id, root) as HTMLButtonElement;
      b("#o-pause").onclick = run(b("#o-pause"), () => send(s.paused ? "unpause" : "pause"));
      b("#o-agent").onclick = run(b("#o-agent"), () => send("setAgent", [agentAddr, BigInt(Math.floor(Date.now() / 1000) + 14 * 86400)], parseEther(chainId === 177 ? "1" : "0.005")));
      b("#o-rearm").onclick = run(b("#o-rearm"), () => send("rearm"));
      b("#o-wd").onclick = run(b("#o-wd"), async () => {
        if (s.assetBalance > 0n) await send("withdraw", [d.asset.address, s.assetBalance, wallet.address]);
        if (s.baseBalance > 0n) await send("withdraw", [d.base.address, s.baseBalance, wallet.address]);
      });
      root.querySelectorAll<HTMLElement>("[data-v]").forEach((c) => (c.onclick = (e) => { e.preventDefault(); vault = c.dataset.v as Address; localStorage.setItem(myVaultKey(chainId), vault); refreshOwner(); }));
      b("#o-forget").onclick = () => { localStorage.removeItem(myVaultKey(chainId)); vault = null; location.reload(); };
    }
    mark();
  }

  ($("#b-connect", root) as HTMLButtonElement).onclick = run($("#b-connect", root) as HTMLButtonElement, async () => { await connect(d); await refreshOwner(); });

  ($("#b-create", root) as HTMLButtonElement).onclick = run($("#b-create", root) as HTMLButtonElement, async () => {
    need();
    if (!d.kestrelFactory) throw new Error("No Kestrel factory on this network yet. Deploy it from the Deploy page first.");
    const val = (k: string) => Number(($(`#f-${k}`, root) as HTMLInputElement).value);
    const bps = (k: string) => Math.round(val(k) * 100);
    const mandate = {
      maxTradeBps: bps("maxTradeBps"), maxSlippageBps: bps("maxSlippageBps"), stopLossBps: bps("stopLossBps"), dailyLossBps: bps("dailyLossBps"),
      maxAssetBps: bps("maxAssetBps"), maxTradesPerDay: val("maxTradesPerDay"), cooldown: val("cooldown"), twapWindow: val("twapWindow"),
    };
    const expiry = BigInt(Math.floor(Date.now() / 1000) + Number(($("#days", root) as HTMLInputElement).value) * 86400);
    const gas = parseEther(($("#gas", root) as HTMLInputElement).value);
    const h = await writeBuffered(d, pub as any, { address: d.kestrelFactory, abi: factoryAbi, functionName: "createVault", args: [session.address, expiry, mandate, d.fees], value: gas });
    $("#c-info", root).innerHTML = `creating… <a href="${explorerTx(d, h)}" target="_blank">tx ↗</a>`;
    const rc = await confirmTx(pub as any, h);
    for (const lg of rc.logs) {
      try { const ev: any = decodeEventLog({ abi: factoryAbi, data: lg.data, topics: lg.topics }); if (ev.eventName === "VaultCreated") vault = ev.args.vault; } catch { /* */ }
    }
    if (!vault) throw new Error("Vault not found in receipt");
    localStorage.setItem(myVaultKey(chainId), vault);
    toast(`✓ vault created ${short(vault)}`);
    await refreshOwner();
  });

  ($("#b-dep", root) as HTMLButtonElement).onclick = run($("#b-dep", root) as HTMLButtonElement, async () => {
    need(); if (!vault) throw new Error("Create the vault first (step 3).");
    const v = parseEther(($("#amt", root) as HTMLInputElement).value || "0");
    const h = await writeBuffered(d, pub as any, { address: vault, abi: vaultAbi, functionName: "depositNative", value: v });
    $("#d-info", root).innerHTML = `depositing… <a href="${explorerTx(d, h)}" target="_blank">tx ↗</a>`;
    await confirmTx(pub as any, h);
    $("#d-info", root).textContent = "✓ deposited";
    await refreshOwner();
  });

  ($("#b-depu", root) as HTMLButtonElement).onclick = run($("#b-depu", root) as HTMLButtonElement, async () => {
    need(); if (!vault) throw new Error("Create the vault first (step 3).");
    const amt = parseUnits(($("#amtu", root) as HTMLInputElement).value || "0", d.base.decimals);
    const allowance = (await pub.readContract({ address: d.base.address, abi: erc20Abi, functionName: "allowance", args: [wallet.address!, vault] })) as bigint;
    if (allowance < amt) { const a = await writeBuffered(d, pub as any, { address: d.base.address, abi: erc20Abi, functionName: "approve", args: [vault, maxUint256] }); await confirmTx(pub as any, a); }
    const h = await writeBuffered(d, pub as any, { address: vault, abi: vaultAbi, functionName: "deposit", args: [d.base.address, amt] });
    await confirmTx(pub as any, h);
    $("#d-info", root).textContent = "✓ USDT deposited";
    await refreshOwner();
  });

  if (wallet.address) refreshOwner();
}
