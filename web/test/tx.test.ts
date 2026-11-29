import { describe, expect, it } from "vitest";
import { buildRequest, maxCost, pickFees, walletErr } from "../src/core/tx";

const from = "0xAC4Db6BB568a2bf76bE55a2Bf168c818f9d537b8" as const;

describe("wallet tx builder (MetaMask mobile safe)", () => {
  it("contract creation has no `to` key and only hex quantities", () => {
    const f = pickFees(500_000_000_000n, 500_001_000_000n, 1_000_000n);
    const r = buildRequest(from, { data: "0x6080", gas: 4_655_198n }, f);
    expect("to" in r).toBe(false);
    expect("value" in r).toBe(false);
    expect(r).toEqual({ from, data: "0x6080", gas: "0x47085e", maxFeePerGas: "0xe8d4b45240", maxPriorityFeePerGas: "0xf4240" });
    for (const [k, v] of Object.entries(r)) if (k !== "from") expect(v).toMatch(/^0x[0-9a-f]+$/);
  });
  it("legacy fallback when the chain has no base fee", () => {
    const f = pickFees(undefined, 100n, null);
    expect(f).toEqual({ kind: "legacy", gasPrice: 110n });
    expect(buildRequest(from, { to: from, gas: 21000n, value: 5n }, f)).toEqual({ from, to: from, value: "0x5", gas: "0x5208", gasPrice: "0x6e" });
  });
  it("tip floored at 0.001 gwei; max cost includes value", () => {
    const f = pickFees(10n, 0n, 0n);
    expect(f).toEqual({ kind: "1559", maxFeePerGas: 1_000_020n, maxPriorityFeePerGas: 1_000_000n });
    expect(maxCost({ gas: 2n, value: 3n }, f)).toBe(2_000_043n);
  });
  it("surfaces the real reason behind MetaMask's -32603", () => {
    const e = { code: -32603, message: "Internal JSON-RPC error.", data: { code: -32000, message: "insufficient funds for gas * price + value" } };
    expect(walletErr(e)).toBe("insufficient funds for gas * price + value (code -32603)");
    const v = { shortMessage: "An internal error was received.", details: "Invalid transaction params: gas must be hex", code: -32603 };
    expect(walletErr(v)).toBe("Invalid transaction params: gas must be hex (code -32603)");
  });
});

import { create2Deploy, CREATE2_DEPLOYER, FACTORY_SALT } from "../src/core/tx";
describe("CREATE2 factory deploy", () => {
  it("calldata is salt ++ initcode to the Arachnid deployer, address is deterministic", () => {
    const c = create2Deploy("0x6080604052");
    expect(c.to).toBe(CREATE2_DEPLOYER);
    expect(c.data).toBe(FACTORY_SALT + "6080604052");
    expect(c.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(create2Deploy("0x6080604052").address).toBe(c.address);
  });
});
