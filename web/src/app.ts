import { createPublicClient, createWalletClient, custom, encodeFunctionData, formatEther, http, type Address, type Hex, type PublicClient } from "viem";
import { buildRequest, isUserReject, maxCost, pickFees, walletErr, type Fees, type TxIn } from "./core/tx";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { hskMainnet, hskTestnet, MAINNET, TESTNET, type Deployment } from "./core/chains";

export const pubTest = createPublicClient({ chain: hskTestnet, transport: http(undefined, { batch: { batchSize: 40, wait: 16 }, retryCount: 4, retryDelay: 400 }) }) as PublicClient;
export const pubMain = createPublicClient({ chain: hskMainnet, transport: http(undefined, { batch: { batchSize: 40, wait: 16 }, retryCount: 4, retryDelay: 400 }) }) as PublicClient;
export const pubFor = (d: Deployment) => (d.chain.id === 177 ? pubMain : pubTest);

/** Mainnet deployment can be completed from the Deploy page; it is saved locally and in the URL. */
export function mainnetDeployment(): Deployment {
  const f = localStorage.getItem("kestrel.mainnet.factory") as Address | null;
  const fb = localStorage.getItem("kestrel.mainnet.fromBlock");
  return { ...MAINNET, kestrelFactory: (f ?? MAINNET.kestrelFactory) as Address | undefined, fromBlock: MAINNET.fromBlock ?? (f && fb ? BigInt(fb) : undefined) };
}
export const deploymentFor = (chainId: number) => (chainId === 177 ? mainnetDeployment() : TESTNET);

declare global { interface Window { ethereum?: any } }

export const wallet: { address?: Address; chainId?: number } = {};
const listeners = new Set<() => void>();
export const onWallet = (f: () => void) => { listeners.add(f); return () => listeners.delete(f); };
const emit = () => listeners.forEach((f) => f());

export function hasInjected() { return typeof window !== "undefined" && !!window.ethereum; }

export async function connect(target: Deployment): Promise<Address> {
  if (!window.ethereum) throw new Error("No browser wallet found. Install MetaMask (or any EIP-1193 wallet) and reload.");
  const a = await freshFrom();
  await switchTo(target);
  await ensureChainPermission(target);
  window.ethereum.on?.("accountsChanged", (acc: string[]) => { wallet.address = acc[0]?.toLowerCase() as Address | undefined; emit(); });
  window.ethereum.on?.("chainChanged", (c: string) => { wallet.chainId = Number(c); emit(); });
  emit();
  return a;
}

export async function switchTo(d: Deployment) {
  const hex = "0x" + d.chain.id.toString(16);
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hex }] });
  } catch (e: any) {
    if (e?.code === 4902 || /Unrecognized chain|not added/i.test(e?.message ?? "")) {
      await window.ethereum.request({ method: "wallet_addEthereumChain", params: [{
        chainId: hex, chainName: d.chain.name, nativeCurrency: d.chain.nativeCurrency,
        rpcUrls: d.chain.rpcUrls.default.http, blockExplorerUrls: [d.chain.blockExplorers.default.url],
      }] });
    } else throw e;
  }
  wallet.chainId = d.chain.id;
  emit();
}

export function injectedWallet(d: Deployment) {
  return createWalletClient({ chain: d.chain, transport: custom(window.ethereum), account: wallet.address! });
}

/**
 * The in-browser agent's session key. It only ever holds the vault's *agent* role: it can trade
 * inside the mandate, it cannot withdraw, change the mandate or outlive its expiry. Never a user's
 * main wallet key.
 */
export function sessionAccount(chainId: number) {
  const k = `kestrel.sessionKey.${chainId}`;
  let pk = localStorage.getItem(k) as Hex | null;
  if (!pk) { pk = generatePrivateKey(); localStorage.setItem(k, pk); }
  return privateKeyToAccount(pk);
}
export function sessionWallet(d: Deployment) {
  return createWalletClient({ chain: d.chain, transport: http(), account: sessionAccount(d.chain.id) });
}

export const myVaultKey = (chainId: number) => `kestrel.vault.${chainId}`;
export { TESTNET, MAINNET };

/** Ask the wallet for the account right now (never a cached one), lowercased. */
export async function freshFrom(): Promise<Address> {
  const accs: unknown = await window.ethereum.request({ method: "eth_requestAccounts" });
  const a = Array.isArray(accs) && typeof accs[0] === "string" ? accs[0].toLowerCase() : "";
  if (!/^0x[0-9a-f]{40}$/.test(a)) throw new Error("Your wallet didn't return an account. Open MetaMask, unlock it, then tap Connect wallet again.");
  wallet.address = a as Address;
  return a as Address;
}

/** Chains this site is permitted on (MetaMask CAIP-25 permissions), or null if the wallet can't tell us. */
async function permittedChains(eth: any): Promise<string[] | null> {
  try {
    const perms: any[] = await eth.request({ method: "wallet_getPermissions" });
    if (!Array.isArray(perms)) return null;
    const pc = perms.find((p) => p?.parentCapability === "endowment:permitted-chains");
    if (!pc) return perms.some((p) => p?.parentCapability === "eth_accounts") ? [] : null;
    const v = pc.caveats?.find((c: any) => c?.type === "restrictNetworkSwitching")?.value;
    return Array.isArray(v) ? v.map((x: string) => String(x).toLowerCase()) : [];
  } catch { return null; }
}

/** MetaMask mobile's in-app browser (its UA always carries "MetaMaskMobile"). */
export const isMetaMaskMobile = () => typeof navigator !== "undefined" && /MetaMaskMobile/i.test(navigator.userAgent);

/** Chains whose account permission we re-granted in this page load. */
const granted = new Set<number>();

/**
 * Root cause of "Invalid parameters: must provide an Ethereum address" (code -32602) on MetaMask mobile >= 8.18
 * (MetaMask/metamask-mobile#40127): eth_sendTransaction checks `from` against the accounts permitted *for the tx's
 * CAIP-2 scope* (eip155:177). When HashKey Chain reaches a site's permission through wallet_addEthereumChain /
 * wallet_switchEthereumChain (requestPermittedChainsPermissionIncremental), MetaMask adds `eip155:177` with an EMPTY
 * account list. The chain then *looks* permitted (wallet_getPermissions lists 0xb1, eth_requestAccounts still returns the
 * account) but every send on it is rejected before any confirmation screen.
 *
 * The fix: wallet_requestPermissions with eth_accounts + HashKey Chain. On mobile that opens the normal connect sheet, and
 * accepting it rebuilds the permission with setNonSCACaipAccountIdsInCaip25CaveatValue, which puts the chosen account on
 * every permitted EVM chain, including 177.
 */
export async function grantAccountOnChain(d: Deployment): Promise<void> {
  const eth = window.ethereum;
  const want = "0x" + d.chain.id.toString(16);
  try {
    await eth.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {}, "endowment:permitted-chains": { caveats: [{ type: "restrictNetworkSwitching", value: [want] }] } }] });
  } catch (e) {
    if (isUserReject(e)) throw new Error(`You closed MetaMask's connect screen. Tap Connect wallet again, keep your account ticked and ${d.chain.name} ticked, then tap Connect.`);
    throw new Error(`MetaMask couldn't update this site's permissions: ${walletErr(e)}`);
  }
  granted.add(d.chain.id);
}

/** Last resort: drop this site's permission and connect from scratch (a fresh connect puts the account on every chain
 *  MetaMask knows, HashKey Chain included, now that it has been added). */
export async function reconnectFresh(d: Deployment): Promise<Address> {
  try { await window.ethereum.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }); } catch { /* older wallets */ }
  const a = await freshFrom();
  await switchTo(d);
  granted.add(d.chain.id);
  return a;
}

/** Make sure the connected account is permitted on this chain for this site. */
export async function ensureChainPermission(d: Deployment, force = false): Promise<void> {
  if (!force && granted.has(d.chain.id)) return;
  const want = "0x" + d.chain.id.toString(16);
  const p = await permittedChains(window.ethereum);
  const missing = p !== null && !p.includes(want);
  // On MetaMask mobile the chain can be listed while its account list is empty, and a dapp can't see that, so re-grant once.
  if (force || missing || isMetaMaskMobile()) {
    await grantAccountOnChain(d);
    await switchTo(d);
    await freshFrom();
  } else granted.add(d.chain.id);
}

const isAddrErr = (e: any) => /must provide (a permitted |an? )Ethereum address|not (been )?authorized|unauthorized/i.test(walletErr(e));

/**
 * Send one transaction through the injected wallet (MetaMask mobile safe): right chain, chain permitted for this
 * site, `from` fetched fresh via eth_requestAccounts (lowercased), gas estimated against the public RPC (never via
 * MetaMask's RPC), explicit EIP-1559 fees (legacy fallback), balance check, minimal hex-only request.
 * Throws with the real reason instead of MetaMask's generic errors.
 */
export async function sendViaWallet(d: Deployment, pub: PublicClient, tx: Omit<TxIn, "gas"> & { gas?: bigint; buffer?: boolean }): Promise<Hex> {
  if (!window.ethereum) throw new Error("No browser wallet found.");
  const eth = window.ethereum;
  const want = "0x" + d.chain.id.toString(16);
  let from = await freshFrom();
  const cur = String(await eth.request({ method: "eth_chainId" })).toLowerCase();
  if (cur !== want) await switchTo(d);
  await ensureChainPermission(d);

  let gas = tx.gas;
  if (gas === undefined) {
    try { gas = await pub.estimateGas({ account: from, to: tx.to, data: tx.data, value: tx.value }); }
    catch (e) { throw new Error(`This transaction would fail on-chain, so it was not sent: ${walletErr(e)}`); }
    if (tx.buffer !== false) gas = (gas * 13n) / 10n + 30_000n;
  }
  const [block, gp, tip, bal] = await Promise.all([
    pub.getBlock().catch(() => null), pub.getGasPrice(), pub.estimateMaxPriorityFeePerGas().catch(() => null), pub.getBalance({ address: from }),
  ]);
  const fees = pickFees(block?.baseFeePerGas, gp, tip);
  const legacy: Fees = { kind: "legacy", gasPrice: (gp * 11n) / 10n };
  const full: TxIn = { to: tx.to, data: tx.data, value: tx.value, gas };
  const need = maxCost(full, fees);
  if (bal < need) throw new Error(`Not enough HSK: this needs up to ${Number(formatEther(need)).toFixed(4)} HSK (gas + value), wallet has ${Number(formatEther(bal)).toFixed(4)}.`);

  // A rejected-by-validation send never creates a transaction, so retrying is safe.
  const errs: string[] = [];
  let f: Fees = fees, addrFixes = 0;
  for (let i = 0; i < 5; i++) {
    try {
      return (await eth.request({ method: "eth_sendTransaction", params: [buildRequest(from, full, f)] })) as Hex;
    } catch (e: any) {
      if (isUserReject(e)) throw new Error("You rejected the transaction in your wallet.");
      errs.push(walletErr(e));
      if (isAddrErr(e) && addrFixes === 0) { addrFixes++; await ensureChainPermission(d, true); from = await freshFrom(); continue; }
      if (isAddrErr(e) && addrFixes === 1) { addrFixes++; from = await reconnectFresh(d); continue; }
      if (isAddrErr(e)) throw new Error(`MetaMask still won't let this site use ${from.slice(0, 6)}… on ${d.chain.name}. In MetaMask: Browser → tap the site icon at the top → Permissions → turn on your account for ${d.chain.name}, then try again. (${errs[errs.length - 1]})`);
      if (f.kind === "1559") { f = legacy; continue; } // some builds choke on 1559 fields for custom chains
      break;
    }
  }
  throw new Error(`${errs[errs.length - 1]}${await rpcHint(eth)}${errs.length > 1 ? ` [earlier: ${errs.slice(0, -1).join(" | ")}]` : ""}`);
}

/** If MetaMask's own RPC for this network is broken, every send fails with -32603. Say so. */
async function rpcHint(eth: any): Promise<string> {
  try { await eth.request({ method: "eth_blockNumber" }); return ""; }
  catch (e) { return ` — your wallet's RPC for this network is failing (${walletErr(e)}). In MetaMask, edit the HashKey Chain network and set RPC URL to https://mainnet.hsk.xyz.`; }
}

/** Contract write through the browser wallet with a 30% gas buffer (estimates on HSK Chain can land a few % short
 *  when a TWAP observation is written between estimate and inclusion), and fail loudly on a revert. */
export async function writeBuffered(d: Deployment, pub: PublicClient, params: any): Promise<Hex> {
  const data = encodeFunctionData({ abi: params.abi, functionName: params.functionName, args: params.args ?? [] } as any);
  return sendViaWallet(d, pub, { to: params.address, data, value: params.value });
}
export async function confirmTx(pub: PublicClient, hash: Hex) {
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`Transaction reverted on-chain (${hash.slice(0, 10)}…). Nothing changed; try again.`);
  return rc;
}
