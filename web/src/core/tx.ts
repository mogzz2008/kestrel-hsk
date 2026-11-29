import { concat, getContractAddress, keccak256, toBytes, toHex, type Address, type Hex } from "viem";

/**
 * Wallet transaction helpers tuned for MetaMask mobile.
 *
 * MetaMask mobile answers a lot of malformed or under-specified requests with a bare
 * -32603 "An internal error was received." and hides the reason in `data`. So we build the
 * smallest possible fully-specified request ourselves: hex quantities only, no `to` key at all
 * for contract creation (null / "" break mobile), gas pre-estimated against the public RPC so
 * MetaMask never has to estimate through its own RPC, and explicit fees so its fee controller
 * never runs on a chain it doesn't know.
 */
export interface TxIn { to?: Address; data?: Hex; value?: bigint; gas: bigint }
export type Fees = { kind: "1559"; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | { kind: "legacy"; gasPrice: bigint };

/** HSK Chain has a flat 500 gwei base fee and ~0 tips. 2x base fee is plenty of headroom; floor the tip at 0.001 gwei
 *  because some wallet builds reject a zero priority fee. */
export function pickFees(baseFee: bigint | null | undefined, gasPrice: bigint, tip: bigint | null | undefined): Fees {
  const prio = tip && tip > 1_000_000n ? tip : 1_000_000n;
  if (baseFee && baseFee > 0n) return { kind: "1559", maxFeePerGas: baseFee * 2n + prio, maxPriorityFeePerGas: prio };
  return { kind: "legacy", gasPrice: (gasPrice * 11n) / 10n };
}

export const maxCost = (tx: TxIn, f: Fees) => tx.gas * (f.kind === "1559" ? f.maxFeePerGas : f.gasPrice) + (tx.value ?? 0n);

export function buildRequest(from: Address, tx: TxIn, f: Fees): Record<string, Hex | Address> {
  const r: Record<string, Hex | Address> = { from };
  if (tx.to) r.to = tx.to; // contract creation: omit the key entirely
  if (tx.data && tx.data !== "0x") r.data = tx.data.startsWith("0x") ? tx.data : (`0x${tx.data}` as Hex);
  if (tx.value && tx.value > 0n) r.value = toHex(tx.value);
  r.gas = toHex(tx.gas);
  if (f.kind === "1559") { r.maxFeePerGas = toHex(f.maxFeePerGas); r.maxPriorityFeePerGas = toHex(f.maxPriorityFeePerGas); }
  else r.gasPrice = toHex(f.gasPrice);
  return r;
}

/** Dig the real reason out of an EIP-1193 / viem error instead of "An internal error was received." */
export function walletErr(e: any): string {
  if (!e) return "Unknown error";
  if (typeof e === "string") return e;
  const parts: string[] = [];
  const add = (s: any) => {
    if (typeof s !== "string") return;
    const t = s.trim();
    if (!t || /^(An )?internal (JSON-RPC )?error( was received)?\.?$/i.test(t)) return;
    if (!parts.some((p) => p.includes(t) || t.includes(p))) parts.push(t);
  };
  const walk = (x: any, depth = 0) => {
    if (!x || depth > 5 || typeof x !== "object") return;
    add(x.data?.message); add(x.data?.originalError?.message); add(x.data?.cause?.message);
    add(x.details); add(x.reason); add(x.shortMessage); add(x.message);
    walk(x.data?.originalError, depth + 1); walk(x.data?.cause, depth + 1); walk(x.cause, depth + 1); walk(x.error, depth + 1);
  };
  walk(e);
  const code = e.code ?? e.cause?.code ?? e.data?.code;
  const msg = parts.join(" · ") || e.message || String(e);
  return code !== undefined && code !== null ? `${msg} (code ${code})` : msg;
}

export const isUserReject = (e: any) => e?.code === 4001 || e?.cause?.code === 4001 || /user (rejected|denied)/i.test(e?.message ?? "");

/** Arachnid's deterministic CREATE2 deployer (present on HSK Chain 177 and 133). Calldata = salt(32) ++ initcode.
 *  Deploying through it is a plain call with a `to`, which MetaMask mobile handles far better than contract creation. */
export const CREATE2_DEPLOYER = "0x4e59b44847b379578588920cA78FbF26c0B4956C" as const;
export const FACTORY_SALT = keccak256(toBytes("kestrel.factory.v1"));
export function create2Deploy(initcode: Hex, salt: Hex = FACTORY_SALT) {
  return {
    to: CREATE2_DEPLOYER as Address,
    data: concat([salt, initcode]),
    address: getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt, bytecode: initcode }),
  };
}
