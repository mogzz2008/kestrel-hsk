import { createPublicClient, createWalletClient, custom, http, type Address, type Hex, type PublicClient } from "viem";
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

/** Write through the browser wallet with a 30% gas buffer (estimates on HSK Chain can land a few % short
 *  when a TWAP observation is written between estimate and inclusion), and fail loudly on a revert. */
export async function writeBuffered(d: Deployment, pub: PublicClient, params: any): Promise<Hex> {
  const account = wallet.address!;
  let gas: bigint | undefined;
  try { gas = ((await pub.estimateContractGas({ ...params, account })) * 13n) / 10n + 30_000n; } catch { gas = undefined; }
  return injectedWallet(d).writeContract({ ...params, gas } as any);
}
export async function confirmTx(pub: PublicClient, hash: Hex) {
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error(`Transaction reverted on-chain (${hash.slice(0, 10)}…). Nothing changed; try again.`);
  return rc;
}
