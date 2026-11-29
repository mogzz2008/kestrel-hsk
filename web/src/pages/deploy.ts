import { type Address, encodeDeployData, formatEther } from "viem";
import { $, esc, toast } from "../ui/dom";
import { connect, deploymentFor, freshFrom, pubFor, sendViaWallet, wallet } from "../app";
import { CREATE2_DEPLOYER, create2Deploy, walletErr } from "../core/tx";
import { explorerAddr, explorerTx } from "../core/chains";
import { factoryAbi, factoryBytecode } from "../core/generated";

export function renderDeploy(root: HTMLElement, q: URLSearchParams) {
  const chainId = Number(q.get("chain") ?? 177);
  const d = deploymentFor(chainId);
  const pub = pubFor(d);
  const market = { router: d.router, dexFactory: d.dexFactory, base: d.base.address, asset: d.asset.address, refFee: d.refFee };
  const data = encodeDeployData({ abi: factoryAbi, bytecode: factoryBytecode, args: [market] });

  root.innerHTML = `
    <section class="hero" style="grid-template-columns:1fr"><div>
      <h1>Deploy Kestrel on <em>${d.chain.name}</em></h1>
      <p>One transaction, signed in <b>your</b> wallet. Nobody else touches a key. The factory is wired to HSKSwap's ${chainId === 177 ? "mainnet" : "testnet"} router,
      V3 factory, USDT and WHSK. After it's deployed, create your vault from <a href="#/launch?chain=${chainId}">Launch</a>.</p>
      <p style="font-size:13px">${chainId === 177 ? `Deploying to testnet instead? <a href="#/deploy?chain=133">Switch</a>` : `<a href="#/deploy?chain=177">Back to mainnet</a>`}</p>
    </div></section>
    <div class="steps">
      <div class="step active" id="d1"><div class="n">1</div><div class="card"><h4>Connect &amp; check gas</h4>
        <p>We add ${d.chain.name} (chain ${d.chain.id}, RPC ${d.chain.rpcUrls.default.http[0]}) to your wallet if needed.</p>
        <button class="btn" id="b-c">Connect wallet</button><div id="gasinfo" style="margin-top:12px;line-height:1.8;color:var(--muted)"></div></div></div>
      <div class="step" id="d2"><div class="n">2</div><div class="card"><h4>Deploy KestrelFactory</h4>
        <div class="code">router     ${d.router}\ndexFactory ${d.dexFactory}\nUSDT       ${d.base.address} (${d.base.decimals} dp)\nWHSK       ${d.asset.address}\nrefFee     ${d.refFee} (${d.refFee / 10000}% pool)</div>
        <p style="margin-top:10px">Bytecode is compiled from <code>contracts/src</code> (solc 0.8.26, optimizer 200, via-IR, cancun) and bundled into this page.</p>
        <button class="btn" id="b-d">Deploy factory</button> <span id="dinfo"></span><div class="err" id="derr" style="margin-top:8px;color:var(--down,#e5484d);font-size:13px;word-break:break-word"></div></div></div>
      <div class="step" id="d3"><div class="n">3</div><div class="card"><h4>Create your vault</h4>
        <p>Opens Launch on this network. Your wallet becomes the owner; this browser's session key becomes the agent.</p>
        <a class="btn" href="#/launch?chain=${chainId}">Create my vault →</a>
        <div class="inrow" style="margin-top:14px;max-width:640px"><input type="text" id="fx" placeholder="Already deployed? Paste the factory address"/><button class="btn ghost" id="b-fx">Use it</button></div></div></div>
      <div class="card"><h3>No wallet extension? Remix fallback</h3><div style="color:var(--muted);line-height:1.7">
        1. Open <a href="https://remix.ethereum.org" target="_blank">remix.ethereum.org</a> and load the repo's <code>contracts/src</code> folder (or the flattened <code>KestrelFactory.flat.sol</code>).<br/>
        2. Compiler 0.8.26, EVM <b>cancun</b>, optimizer on (200 runs), <b>Enable via-IR</b>.<br/>
        3. Deploy &amp; Run → Environment “Injected Provider - MetaMask” on chain ${d.chain.id}. Contract <code>KestrelFactory</code>, constructor tuple:<br/>
        <div class="code" style="margin-top:6px">["${d.router}","${d.dexFactory}","${d.base.address}","${d.asset.address}",${d.refFee}]</div>
        4. Paste the deployed address into step 3 above.</div></div>
    </div>`;

  const cur = localStorage.getItem("kestrel.mainnet.factory");
  if (chainId === 177 && cur) $("#dinfo", root).innerHTML = `current mainnet factory <a class="num" target="_blank" href="${explorerAddr(d, cur)}">${cur}</a>`;

  const run = (btn: HTMLButtonElement, f: () => Promise<void>) => async () => {
    btn.disabled = true;
    try { await f(); } catch (e: any) { const m = walletErr(e); toast(`⚠️ ${esc(m)}`, 15000); const el = btn.parentElement?.querySelector(".err") as HTMLElement | null; if (el) el.textContent = m; } finally { btn.disabled = false; }
  };

  ($("#b-c", root) as HTMLButtonElement).onclick = run($("#b-c", root) as HTMLButtonElement, async () => {
    await connect(d);
    const [bal, gp] = await Promise.all([pub.getBalance({ address: wallet.address! }), pub.getGasPrice()]);
    let gDeploy = 4_200_000n;
    try { const c2 = create2Deploy(data); gDeploy = await pub.estimateGas({ account: wallet.address!, to: c2.to, data: c2.data }); } catch { /* fall back to measured 3.85M + margin */ }
    const gVault = 3_100_000n;
    const cost = (g: bigint) => Number(formatEther(g * gp));
    const total = cost(gDeploy) + cost(gVault);
    $("#gasinfo", root).innerHTML = `Wallet balance <b class="num">${Number(formatEther(bal)).toFixed(4)} HSK</b> · gas price <b class="num">${(Number(gp) / 1e9).toFixed(1)} gwei</b><br/>
      Factory deploy ≈ <b class="num">${gDeploy.toLocaleString()}</b> gas ≈ <b class="num">${cost(gDeploy).toFixed(3)} HSK</b> · vault ≈ <b class="num">${cost(gVault).toFixed(3)} HSK</b><br/>
      Total ≈ <b class="num">${total.toFixed(3)} HSK</b> plus whatever you deposit and the agent's gas. ${Number(formatEther(bal)) < total * 1.3 ? '<span class="tag stop">top up first</span>' : '<span class="tag buy">enough HSK</span>'}`;
    $("#d1", root).classList.add("done"); $("#d2", root).classList.add("active");
  });

  ($("#b-d", root) as HTMLButtonElement).onclick = run($("#b-d", root) as HTMLButtonElement, async () => {
    if (!wallet.address) await connect(d);
    const el = $("#derr", root); el.textContent = "";
    // Deploy through the deterministic CREATE2 deployer: a normal call with a `to`, hex data, hex gas, explicit fees.
    // MetaMask mobile rejects/mishandles wallet-side contract creation; this sidesteps it. Address is known up front.
    const c2 = create2Deploy(data);
    const hasDeployer = ((await pub.getCode({ address: CREATE2_DEPLOYER })) ?? "0x").length > 2;
    let addr = c2.address as Address;
    let block: bigint | undefined;
    if (hasDeployer && ((await pub.getCode({ address: addr })) ?? "0x").length > 2) {
      toast("This exact factory is already deployed. Using it.");
    } else {
      const from = await freshFrom();
      // Fallback for chains without the deployer: plain contract creation (no `to` key at all).
      const tx = hasDeployer ? { to: c2.to, data: c2.data } : { data };
      let gas: bigint;
      try { gas = (await pub.estimateGas({ account: from, ...tx })) * 12n / 10n; }
      catch (e) { throw new Error(`Deploy simulation failed, nothing sent: ${walletErr(e)}`); }
      const h = await sendViaWallet(d, pub, { ...tx, gas });
      $("#dinfo", root).innerHTML = `deploying… <a href="${explorerTx(d, h)}" target="_blank">tx ↗</a>`;
      const rc = await pub.waitForTransactionReceipt({ hash: h });
      if (rc.status !== "success") throw new Error("Deploy reverted on-chain. Check you have enough HSK for gas and try again.");
      block = rc.blockNumber;
      if (!hasDeployer) { if (!rc.contractAddress) throw new Error("No contract address in receipt."); addr = rc.contractAddress as Address; }
      if (((await pub.getCode({ address: addr })) ?? "0x").length <= 2) throw new Error(`Deploy tx succeeded but no code at ${addr}.`);
    }
    if (block === undefined) block = await pub.getBlockNumber();
    if (chainId === 177) { localStorage.setItem("kestrel.mainnet.factory", addr); localStorage.setItem("kestrel.mainnet.fromBlock", String(block)); }
    $("#dinfo", root).innerHTML = `✓ KestrelFactory <a class="num" target="_blank" href="${explorerAddr(d, addr)}">${addr}</a> (block ${block})`;
    $("#d2", root).classList.add("done"); $("#d3", root).classList.add("active");
    toast("✓ factory deployed. Send this address to your teammate so it goes in the README and chains.ts.", 9000);
  });

  ($("#b-fx", root) as HTMLButtonElement).onclick = () => {
    const v = ($("#fx", root) as HTMLInputElement).value.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(v)) return toast("Not an address");
    if (chainId === 177) localStorage.setItem("kestrel.mainnet.factory", v);
    toast("✓ saved");
  };
}
