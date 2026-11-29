/**
 * Kestrel copilot: turns plain English into Settings changes or questions.
 * Deterministic by default (works offline, no API key). Every change goes through
 * clampSettings, and the vault's on-chain mandate is a second, harder cap.
 */
import { clampSettings, PRESETS, type Risk, type Settings } from "./strategy";

export type Ask = "status" | "pnl" | "positions" | "why" | "help" | "limits" | "trip";

export interface CopilotResult {
  settings: Settings;
  changed: string[]; // human-readable list of changes
  ask?: Ask;
  reply: string;
}

const num = (s: string) => Number(s.replace(/,/g, ""));

interface Rule { re: RegExp; apply: (m: RegExpMatchArray, s: Settings, nav: number) => Partial<Settings> | null; label: (s: Settings) => string }

const RULES: Rule[] = [
  { re: /(?:stop[\s-]?loss|\bsl\b)[^\d]{0,20}(\d+(?:\.\d+)?)\s*%?/i,
    apply: (m) => ({ stopLossPct: num(m[1]) }), label: (s) => `stop-loss ${s.stopLossPct}%` },
  { re: /(?:take[\s-]?profit|\btp\b|profit target)[^\d]{0,20}(\d+(?:\.\d+)?)\s*%?/i,
    apply: (m) => ({ takeProfitPct: num(m[1]) }), label: (s) => `take-profit ${s.takeProfitPct}%` },
  { re: /(?:max(?:imum)?\s*(?:trade|position|size|order)|position size|trade size|size)[^\d]{0,20}(\d+(?:\.\d+)?)\s*(%|usdt|usd|\$)?/i,
    apply: (m, _s, nav) => {
      const v = num(m[1]);
      const unit = (m[2] || "").toLowerCase();
      if (unit === "%" || !unit) return { maxTradePct: v };
      return nav > 0 ? { maxTradePct: (v / nav) * 100 } : null;
    }, label: (s) => `max trade ${s.maxTradePct.toFixed(1)}% of NAV` },
  { re: /(?:every|interval|frequency|check every)[^\d]{0,10}(\d+)\s*(s|sec|secs|seconds|m|min|mins|minutes|h|hours?)\b/i,
    apply: (m) => {
      const v = num(m[1]); const u = m[2][0].toLowerCase();
      return { intervalSec: u === "h" ? v * 3600 : u === "m" ? v * 60 : v };
    }, label: (s) => `checks every ${s.intervalSec}s` },
  { re: /(?:min(?:imum)?\s*)?arb(?:itrage)?\s*(?:profit|edge|threshold)?[^\d]{0,15}(\d+(?:\.\d+)?)\s*(bps|bp|%)/i,
    apply: (m) => ({ minArbProfitBps: m[2] === "%" ? num(m[1]) * 100 : num(m[1]) }), label: (s) => `min arbitrage profit ${s.minArbProfitBps} bps` },
  { re: /(?:spread|entry|discount|premium)[^\d]{0,20}(\d+(?:\.\d+)?)\s*(bps|bp|%)/i,
    apply: (m) => ({ spreadEntryBps: m[2] === "%" ? num(m[1]) * 100 : num(m[1]) }), label: (s) => `spread entry ${s.spreadEntryBps} bps` },
];

const RISK_WORDS: [RegExp, Risk][] = [
  [/\b(conservative|safe|careful|low risk|cautious|defensive)\b/i, "conservative"],
  [/\b(balanced|moderate|medium|normal)\b/i, "balanced"],
  [/\b(aggressive|degen|high risk|risky|yolo|bold)\b/i, "aggressive"],
];

export const HELP = [
  "Try:",
  "• “set stop loss to 3%” · “take profit 8%”",
  "• “max trade 20 USDT” or “max trade 15%”",
  "• “check every 30 seconds” · “trade less often”",
  "• “be more conservative” · “go aggressive”",
  "• “min arb profit 25 bps” · “spread entry 1%”",
  "• “pause” · “resume” · “turn off arbitrage”",
  "• “how are we doing?” · “positions” · “why did you trade?” · “limits”",
].join("\n");

export function interpret(text: string, current: Settings, nav: number, mandateMaxTradePct = 25): CopilotResult {
  const t = text.trim();
  let next: Settings = { ...current };
  const changed: string[] = [];
  let ask: Ask | undefined;

  for (const [re, r] of RISK_WORDS) {
    if (re.test(t) && /\b(be|go|switch|set|make|mode|risk|more|less|profile|appetite|play)\b/i.test(t) || new RegExp(`^\\s*${re.source}\\s*$`, "i").test(t)) {
      next = { ...next, ...PRESETS[r] };
      changed.push(`risk profile → ${r}`);
      break;
    }
  }
  if (/less often|slow down|calm down|fewer trades/i.test(t)) { next.intervalSec = Math.min(3600, next.intervalSec * 2); changed.push(`checks every ${next.intervalSec}s`); }
  if (/more often|speed up|faster|more trades/i.test(t)) { next.intervalSec = Math.max(10, Math.round(next.intervalSec / 2)); changed.push(`checks every ${next.intervalSec}s`); }

  for (const r of RULES) {
    const m = t.match(r.re);
    if (!m) continue;
    const patch = r.apply(m, next, nav);
    if (patch) { next = clampSettings({ ...next, ...patch }, mandateMaxTradePct); changed.push(r.label(next)); }
  }

  if (/\b(turn off|disable|stop|no)\b.*\barb/i.test(t)) { next.arbEnabled = false; changed.push("arbitrage off"); }
  else if (/\b(turn on|enable|start|resume)\b.*\barb/i.test(t)) { next.arbEnabled = true; changed.push("arbitrage on"); }
  if (/\b(turn off|disable|stop|no)\b.*\b(spread|directional|mean)/i.test(t)) { next.spreadEnabled = false; changed.push("spread trading off"); }
  else if (/\b(turn on|enable|start|resume)\b.*\b(spread|directional|mean)/i.test(t)) { next.spreadEnabled = true; changed.push("spread trading on"); }

  if (!changed.length) {
    if (/^\s*(pause|stop|halt|freeze|kill)\b|stop trading|pause trading|emergency/i.test(t)) { next.paused = true; changed.push("agent paused"); }
    else if (/^\s*(resume|start|unpause|go|continue)\b|start trading|resume trading/i.test(t)) { next.paused = false; changed.push("agent running"); }
  }

  if (/(btc|eth|sol|doge|bitcoin|ethereum)\b/i.test(t) && /\b(trade|buy|target|switch|add)\b/i.test(t)) {
    return { settings: next, changed, reply: "This vault is wired to HSKSwap's WHSK/USDT pools, so HSK is the only target asset for now. Other pairs need a new vault from the factory." };
  }

  if (/how are we|pnl|p&l|profit|performance|doing|returns?\b/i.test(t) && !changed.length) ask = "pnl";
  else if (/position|holding|exposure|balance|inventory/i.test(t) && !changed.length) ask = "positions";
  else if (/why|reason|explain|last (trade|decision)/i.test(t) && !changed.length) ask = "why";
  else if (/limit|mandate|rules|guard|cap/i.test(t) && !changed.length) ask = "limits";
  else if (/status|state|what.*doing/i.test(t) && !changed.length) ask = "status";
  else if (/help|what can you|commands|\?$/i.test(t) && !changed.length) ask = "help";

  next = clampSettings(next, mandateMaxTradePct);
  let reply: string;
  if (changed.length) reply = `Done: ${changed.join(", ")}.` + (next.maxTradePct < (current.maxTradePct ?? 0) || /max trade/.test(changed.join()) ? "" : "");
  else if (ask === "help" || !ask) reply = ask ? HELP : `I didn't catch a setting in that. ${HELP}`;
  else reply = "";
  return { settings: next, changed, ask, reply };
}
