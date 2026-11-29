// MetaMask wallet simulator for E2E on a local anvil fork of HashKey Chain (177). Never touches mainnet.
// MODE=mobile reproduces MetaMask mobile >= 8.18 permission semantics using MetaMask's own
// @metamask/chain-agnostic-permission library and the logic of app/core/RPCMethods:
//   - wallet_switchEthereumChain is a no-op when the site's network is already the target (no permission check)
//   - a chain added by switch/addEthereumChain is merged into CAIP-25 with accounts: [] (requestPermittedChainsPermissionIncremental)
//   - eth_sendTransaction runs checkActiveAccountAndChainId: accounts for scope eip155:<chain>; none => -32602
//     "Invalid parameters: must provide an Ethereum address."
//   - wallet_requestPermissions = connect sheet accepted with defaults: setChainIdsInCaip25CaveatValue + setNonSCACaipAccountIdsInCaip25CaveatValue
// MODE=extension: MetaMask extension (from must be a permitted account of the origin; chain switch grants chain+accounts).
// START=mohammad seeds the state seen on Mohammad's phone: site connected on Ethereum, HashKey added later
// (eip155:177 with no accounts), MetaMask's network for the site = HashKey Chain.
import http from "node:http";
import * as cap from "@metamask/chain-agnostic-permission";
import { createPublicClient, http as vhttp } from "viem";

const MODE = process.env.MODE ?? "mobile";
const START = process.env.START ?? "mohammad";
const FORK = process.env.FORK ?? "http://127.0.0.1:8546";
const PORT = Number(process.env.PORT ?? 8555);
const ACCOUNT = (process.env.ACCOUNT ?? "0xAC4Db6BB568a2bf76bE55a2Bf168c818f9d537b8").toLowerCase();
const fork = createPublicClient({ transport: vhttp(FORK) });
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const networks = new Set(["0x1", "0xb1"]); // MetaMask already has HashKey Chain (he added it)
let domainChain = "0xb1";
let caveat = null;
const empty = () => ({ requiredScopes: {}, optionalScopes: {}, sessionProperties: { "eip1193-compatible": true }, isMultichainOrigin: false });
const rpcErr = (code, message) => Object.assign(new Error(message), { code });
const merge = (a, b) => {
  const out = structuredClone(a);
  for (const k of ["requiredScopes", "optionalScopes"]) for (const [s, o] of Object.entries(b[k])) {
    out[k][s] = out[k][s] ? { accounts: [...new Set([...out[k][s].accounts, ...o.accounts])] } : o;
  }
  return out;
};
const ethChains = () => (caveat ? cap.getPermittedEthChainIds(caveat) : []);
const caipAcc = (a) => `eip155:0:${a}`;
function connectSheetAccept(requested) {
  const base = caveat ? merge(caveat, requested) : requested;
  const requestedChains = cap.getAllScopesFromCaip25CaveatValue(requested).filter((c) => c.startsWith("eip155:"));
  const all = [...networks].map((h) => `eip155:${parseInt(h, 16)}`);
  const chains = [...new Set([...requestedChains, ...all, ...(caveat ? cap.getAllScopesFromCaip25CaveatValue(caveat).filter((c) => c.startsWith("eip155:")) : [])])];
  caveat = cap.setNonSCACaipAccountIdsInCaip25CaveatValue(cap.setChainIdsInCaip25CaveatValue(base, chains), [caipAcc(ACCOUNT)]);
  log("connect sheet accepted -> chains", chains.join(","));
}
function incrementalChain(chainHex) {
  const add = cap.setPermittedEthChainIds(empty(), [chainHex]);
  if (MODE === "extension") { caveat = cap.setEthAccounts(merge(caveat ?? empty(), add), [ACCOUNT]); return; }
  caveat = merge(caveat ?? empty(), add); // MetaMask mobile: new scope keeps accounts: []
  log("switch-chain approval accepted -> eip155:" + parseInt(chainHex, 16) + " accounts", JSON.stringify(caveat.optionalScopes[`eip155:${parseInt(chainHex, 16)}`].accounts));
}
if (START === "mohammad") {
  caveat = cap.setEthAccounts(cap.setPermittedEthChainIds(empty(), ["0x1"]), [ACCOUNT]);
  caveat = merge(caveat, cap.setPermittedEthChainIds(empty(), ["0xb1"]));
}
const accountsForScope = (scope) => (caveat ? cap.getEthAccountsForScope(caveat, scope).map((a) => a.toLowerCase()) : []);
const anyAccounts = () => (caveat ? cap.getEthAccounts(caveat).map((a) => a.toLowerCase()) : []);
const sent = [];

async function handle({ method, params = [] }) {
  switch (method) {
    case "eth_accounts": return anyAccounts();
    case "eth_requestAccounts":
      if (anyAccounts().length) return anyAccounts();
      connectSheetAccept(cap.getCaip25PermissionFromLegacyPermissions({})[cap.Caip25EndowmentPermissionName].caveats[0].value);
      return anyAccounts();
    case "eth_chainId": return domainChain;
    case "net_version": return String(parseInt(domainChain, 16));
    case "wallet_getPermissions": {
      if (!caveat) return [];
      const out = [{ parentCapability: "eth_accounts", caveats: [{ type: "restrictReturnedAccounts", value: anyAccounts() }] }];
      const ch = ethChains(); if (ch.length) out.push({ parentCapability: "endowment:permitted-chains", caveats: [{ type: "restrictNetworkSwitching", value: ch }] });
      return out;
    }
    case "wallet_requestPermissions": {
      const req = cap.getCaip25PermissionFromLegacyPermissions(params[0])[cap.Caip25EndowmentPermissionName].caveats[0].value;
      connectSheetAccept(req);
      return handle({ method: "wallet_getPermissions" });
    }
    case "wallet_revokePermissions": caveat = null; log("permissions revoked"); return null;
    case "wallet_addEthereumChain": networks.add(params[0].chainId.toLowerCase()); // falls through to switch
    case "wallet_switchEthereumChain": {
      const c = params[0].chainId.toLowerCase();
      if (!networks.has(c)) throw rpcErr(4902, `Unrecognized chain ID "${c}".`);
      if (domainChain === c) return null; // mobile: no permission check at all
      if (!ethChains().includes(c)) incrementalChain(c);
      domainChain = c; return null;
    }
    case "eth_sendTransaction": {
      const tx = params[0];
      if (!tx || typeof tx !== "object") throw rpcErr(-32602, "Invalid parameters: expected the first parameter to be an object");
      if (!/^0x[0-9a-fA-F]{40}$/.test(tx.from ?? "")) throw rpcErr(-32602, `Invalid "from" address ${tx.from}: not a string or invalid format.`);
      if (tx.gasPrice && (tx.maxFeePerGas || tx.maxPriorityFeePerGas)) throw rpcErr(-32602, "Invalid transaction params: specified gasPrice but also included maxFeePerGas");
      const from = tx.from.toLowerCase();
      const scope = tx.chainId ? `eip155:${BigInt(tx.chainId)}` : `eip155:${parseInt(domainChain, 16)}`;
      const permitted = MODE === "mobile" ? accountsForScope(scope) : anyAccounts();
      if (!permitted.includes(from)) {
        log(`REJECT eth_sendTransaction scope=${scope} permitted=${JSON.stringify(permitted)}`);
        if (permitted.length) throw rpcErr(-32602, "Invalid parameters: must provide a permitted Ethereum address.");
        throw rpcErr(-32602, "Invalid parameters: must provide an Ethereum address.");
      }
      if (domainChain !== "0xb1") throw rpcErr(-32603, "test wallet only signs on the local HashKey fork");
      const h = await fork.request({ method: "eth_sendTransaction", params: [tx] }); // anvil --auto-impersonate
      sent.push(h); log("SENT", tx.to ?? "(create)", h);
      return h;
    }
    case "sim_state": return { caveat, domainChain, sent };
    default: return fork.request({ method, params });
  }
}

http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "content-type");
  if (req.method === "OPTIONS") return res.end();
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    let j; try { j = JSON.parse(body); } catch { return res.end("{}"); }
    if (!["eth_blockNumber", "eth_call", "eth_getBalance"].includes(j.method)) log("<-", j.method);
    try { res.end(JSON.stringify({ result: (await handle(j)) ?? null })); }
    catch (e) { res.end(JSON.stringify({ error: { code: e.code ?? -32000, message: e.shortMessage ?? e.message } })); }
  });
}).listen(PORT, () => log(`MetaMask ${MODE} sim (${START}) for ${ACCOUNT} on :${PORT}, fork ${FORK}`));
