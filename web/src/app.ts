import { createPublicClient, createWalletClient, custom, encodeFunctionData, formatEther, http, type Address, type Hex, type PublicClient } from "viem";
import { buildRequest, isUserReject, maxCost, pickFees, walletErr, type TxIn } from "./core/tx";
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
  const [a] = await window.ethereum.request({ method: "eth_requestAccounts" });
  wallet.address = a;
  await switchTo(target);
  window.ethereum.on?.("accountsChanged", (acc: string[]) => { wallet.address = acc[0] as Address; emit(); });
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

/**
 * Send one transaction through the injected wallet (MetaMask mobile safe): checks the wallet is on the right chain,
 * uses the wallet's *current* account, estimates gas against the public RPC (never through MetaMask's RPC), sets
 * explicit EIP-1559 fees (legacy gasPrice fallback), checks balance, and sends a minimal hex-only request.
 * Throws with the real reason instead of MetaMask's generic -32603.
 */
export async function sendViaWallet(d: Deployment, pub: PublicClient, tx: Omit<TxIn, "gas"> & { gas?: bigint; buffer?: boolean }): Promise<Hex> {
  if (!window.ethereum) throw new Error("No browser wallet found.");
  const eth = window.ethereum;
  const want = "0x" + d.chain.id.toString(16);
  const cur = String(await eth.request({ method: "eth_chainId" })).toLowerCase();
  if (cur !== want) await switchTo(d);
  const accs: string[] = await eth.request({ method: "eth_accounts" }).catch(() => []);
  const from = (accs?.[0] ?? wallet.address) as Address;
  if (!from) throw new Error("Wallet not connected. Tap Connect wallet first.");
  wallet.address = from;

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
  const full: TxIn = { to: tx.to, data: tx.data, value: tx.value, gas };
  const need = maxCost(full, fees);
  if (bal < need) throw new Error(`Not enough HSK: this needs up to ${Number(formatEther(need)).toFixed(4)} HSK (gas + value), wallet has ${Number(formatEther(bal)).toFixed(4)}.`);

  const send = (f: typeof fees) => eth.request({ method: "eth_sendTransaction", params: [buildRequest(from, full, f)] }) as Promise<Hex>;
  try {
    return await send(fees);
  } catch (e1: any) {
    if (isUserReject(e1)) throw new Error("You rejected the transaction in your wallet.");
    // Some MetaMask mobile builds choke on 1559 fields for custom chains: retry once as a legacy tx.
    // Safe: a -32603 here means MetaMask never created the transaction.
    if (fees.kind === "1559") {
      try { return await send({ kind: "legacy", gasPrice: (gp * 11n) / 10n }); }
      catch (e2: any) {
        if (isUserReject(e2)) throw new Error("You rejected the transaction in your wallet.");
        throw new Error(`${walletErr(e2)}${await rpcHint(eth)} [first try: ${walletErr(e1)}]`);
      }
    }
    throw new Error(`${walletErr(e1)}${await rpcHint(eth)}`);
  }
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
