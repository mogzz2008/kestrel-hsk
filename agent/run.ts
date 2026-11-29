/**
 * Headless Kestrel agent. Same decision core as the in-browser agent.
 *
 *   AGENT_PK=0x... VAULT=0x... NETWORK=testnet npx tsx agent/run.ts [--once] [--watch]
 *
 * --watch decides and logs without sending anything (no key needed).
 * The key only ever controls the agent role of ONE vault: it cannot withdraw,
 * cannot change the mandate, and expires on the date the owner set.
 */
import fs from "node:fs";
import path from "node:path";
import { createPublicClient, createWalletClient, http, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { MAINNET, TESTNET } from "../web/src/core/chains";
import { KestrelAgent, type AgentState, type LogEvent } from "../web/src/core/engine";

const net = (process.env.NETWORK ?? "testnet") === "mainnet" ? MAINNET : TESTNET;
const vault = (process.env.VAULT ?? net.demoVault) as Address;
if (!vault) throw new Error("set VAULT");
const watch = process.argv.includes("--watch") || !process.env.AGENT_PK;
const once = process.argv.includes("--once");

const dir = path.join(path.dirname(new URL(import.meta.url).pathname), "state");
fs.mkdirSync(dir, { recursive: true });
const stateFile = path.join(dir, `${net.chain.id}-${vault}.json`);
const logFile = path.join(dir, `${net.chain.id}-${vault}.jsonl`);

const store = {
  load: (): AgentState | undefined => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : undefined),
  save: (s: AgentState) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 1)),
};
const log = (e: LogEvent) => {
  const line = JSON.stringify(e, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  fs.appendFileSync(logFile, line + "\n");
  const ts = new Date(e.t * 1000).toISOString().slice(11, 19);
  console.log(`${ts} [${e.kind}] ${e.text}${e.tx ? `  ${net.chain.blockExplorers.default.url}/tx/${e.tx}` : ""}`);
  if (e.decision && e.kind === "decision") for (const c of e.decision.checks) console.log(`          ${c.pass ? "✓" : "✗"} ${c.rule}: ${c.detail}`);
};

const pub = createPublicClient({ chain: net.chain, transport: http() });
const wallet = watch ? null : createWalletClient({ chain: net.chain, transport: http(), account: privateKeyToAccount(process.env.AGENT_PK as Hex) });
const agent = new KestrelAgent(pub as any, wallet as any, net, vault, store, log, net.chain.id === 177 ? "cex" : "ema");
if (process.env.RISK) agent.setSettings({ ...agent.state.settings, risk: process.env.RISK as any });
if (process.env.INTERVAL_SEC) agent.setSettings({ ...agent.state.settings, intervalSec: Number(process.env.INTERVAL_SEC) });

console.log(`Kestrel agent on ${net.label} · vault ${vault} · ${watch ? "WATCH (no tx)" : `agent ${wallet!.account.address}`}`);
for (;;) {
  await agent.tick();
  if (once) break;
  await new Promise((r) => setTimeout(r, agent.state.settings.intervalSec * 1000));
}
