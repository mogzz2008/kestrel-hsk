#!/usr/bin/env python3
"""Regenerate web/src/core/generated.ts from Foundry artifacts (run after `forge build`)."""
import json, pathlib
root = pathlib.Path(__file__).resolve().parent.parent
v = json.load(open(root / "contracts/out/KestrelVault.sol/KestrelVault.json"))
f = json.load(open(root / "contracts/out/KestrelFactory.sol/KestrelFactory.json"))
s = "// AUTO-GENERATED from contracts/out by scripts/gen-abi.py. Do not edit.\n"
s += "export const vaultAbi = " + json.dumps(v["abi"]) + " as const;\n"
s += "export const factoryAbi = " + json.dumps(f["abi"]) + " as const;\n"
s += "export const factoryBytecode = '" + f["bytecode"]["object"] + "' as `0x${string}`;\n"
(root / "web/src/core/generated.ts").write_text(s)
print("wrote", len(s), "bytes")
