// A tiny EIP-1193 "test wallet" for automated E2E runs on HSK *testnet* only.
// The page gets a window.ethereum shim that POSTs here; this process signs with a
// throwaway testnet key from the environment. Refuses any chain but 133.
import http from "node:http";
import { createWalletClient, createPublicClient, http as vhttp } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hskTestnet } from "../web/src/core/chains.ts";

const pk = process.env.JUDGE_PK;
if (!pk) throw new Error("JUDGE_PK missing");
const account = privateKeyToAccount(pk);
const wallet = createWalletClient({ chain: hskTestnet, transport: vhttp(), account });
const pub = createPublicClient({ chain: hskTestnet, transport: vhttp() });
const PORT = Number(process.env.PORT ?? 8555);

async function handle({ method, params = [] }) {
  switch (method) {
    case "eth_requestAccounts": case "eth_accounts": return [account.address];
    case "eth_chainId": return "0x85";
    case "net_version": return "133";
    case "wallet_switchEthereumChain":
      if (params[0]?.chainId !== "0x85") throw Object.assign(new Error("test wallet is testnet-only"), { code: 4902 });
      return null;
    case "wallet_addEthereumChain": return null;
    case "eth_sendTransaction": {
      const tx = params[0];
      const h = await wallet.sendTransaction({
        to: tx.to ?? undefined, data: tx.data, value: tx.value ? BigInt(tx.value) : 0n,
        gas: tx.gas ? BigInt(tx.gas) : undefined,
      });
      console.log("sent", h);
      return h;
    }
    default: return pub.request({ method, params });
  }
}

http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  if (req.method === "OPTIONS") return res.end();
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    try {
      const r = await handle(JSON.parse(body));
      res.end(JSON.stringify({ result: r }, (_k, v) => (typeof v === "bigint" ? "0x" + v.toString(16) : v)));
    } catch (e) {
      res.end(JSON.stringify({ error: { code: e.code ?? -32000, message: e.shortMessage ?? e.message } }));
    }
  });
}).listen(PORT, () => console.log(`test wallet ${account.address} on :${PORT}`));
