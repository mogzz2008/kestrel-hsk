/**
 * Optional LLM copilot (bring your own OpenAI-compatible endpoint; the key stays in this browser).
 * The model only proposes a *patch* to the agent's Settings. `sanitizePatch` keeps whitelisted
 * fields of the right type, `clampSettings` bounds them, and the vault's on-chain mandate is the
 * hard cap no prompt can reach. If the call fails, the deterministic copilot answers instead.
 */
import { clampSettings, type Settings } from "./strategy";
import type { Ask } from "./copilot";

export interface LlmConfig { url: string; model: string; key: string }
const KEY = "kestrel.llm";

export function loadLlm(): LlmConfig | null {
  try { const c = JSON.parse(localStorage.getItem(KEY) ?? "null"); return c && c.url && c.model ? c : null; } catch { return null; }
}
export function saveLlm(c: LlmConfig | null) { if (c) localStorage.setItem(KEY, JSON.stringify(c)); else localStorage.removeItem(KEY); }

const NUM = ["maxTradePct", "stopLossPct", "takeProfitPct", "minArbProfitBps", "spreadEntryBps", "intervalSec"] as const;
const BOOL = ["arbEnabled", "spreadEnabled", "paused"] as const;
const RISK = ["conservative", "balanced", "aggressive"];
const ASKS: Ask[] = ["status", "pnl", "positions", "why", "help", "limits", "trip"];

/** Keep only known Settings fields with the right types. Anything else the model says is dropped. */
export function sanitizePatch(p: unknown): Partial<Settings> {
  const out: Partial<Settings> = {};
  if (!p || typeof p !== "object") return out;
  const o = p as Record<string, unknown>;
  for (const k of NUM) { const v = Number(o[k]); if (o[k] !== undefined && o[k] !== null && Number.isFinite(v)) (out as any)[k] = v; }
  for (const k of BOOL) if (typeof o[k] === "boolean") (out as any)[k] = o[k];
  if (typeof o.risk === "string" && RISK.includes(o.risk)) out.risk = o.risk as Settings["risk"];
  return out;
}

/** Apply a sanitized patch through the same clamps as the deterministic copilot; returns the list of real changes. */
export function applyPatch(s: Settings, patch: Partial<Settings>, mandateMaxTradePct: number): { settings: Settings; changed: string[] } {
  const next = clampSettings({ ...s, ...patch }, mandateMaxTradePct);
  const changed = (Object.keys(patch) as (keyof Settings)[]).filter((k) => next[k] !== s[k]).map((k) => `${k} ${String(s[k])} → ${String(next[k])}`);
  return { settings: next, changed };
}

const SYSTEM = `You are Kestrel's trading copilot on HSK Chain. The user talks to you about an autonomous agent that trades WHSK/USDT on HSKSwap
(atomic fee-tier arbitrage, DEX-vs-CEX spread trades, stop-loss / take-profit). You can only change the agent's own settings.
The vault's on-chain mandate (max trade size, slippage vs TWAP, exposure cap, daily loss, stop-loss breaker) is enforced by the
contract and you cannot change or bypass it; say so if asked. Never ask for keys or seed phrases.
Settings fields: risk ("conservative"|"balanced"|"aggressive"), maxTradePct (1-25, % of NAV), stopLossPct (0.5-20), takeProfitPct (0.5-50),
minArbProfitBps (1-500), spreadEntryBps (10-1000), intervalSec (10-3600), arbEnabled, spreadEnabled, paused (booleans).
Reply ONLY with JSON: {"reply": "<= 3 short sentences", "patch": {only fields to change}, "ask": optional one of ${ASKS.join("|")} when the user asks a question the app should answer with live data}.`;

export async function llmInterpret(cfg: LlmConfig, text: string, settings: Settings, context: Record<string, unknown>, signal?: AbortSignal) {
  const r = await fetch(cfg.url.replace(/\/$/, "") + "/chat/completions", {
    method: "POST", signal,
    headers: { "content-type": "application/json", ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) },
    body: JSON.stringify({
      model: cfg.model, temperature: 0.2, response_format: { type: "json_object" },
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: JSON.stringify({ message: text, settings, context }) }],
    }),
  });
  if (!r.ok) throw new Error(`LLM HTTP ${r.status}`);
  const j = await r.json();
  const content: string = j?.choices?.[0]?.message?.content ?? "";
  const m = content.match(/\{[\s\S]*\}/);
  const parsed = m ? JSON.parse(m[0]) : {};
  const ask = ASKS.includes(parsed.ask) ? (parsed.ask as Ask) : undefined;
  return { reply: String(parsed.reply ?? "").slice(0, 600), patch: sanitizePatch(parsed.patch), ask };
}
