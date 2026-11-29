export const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector(sel) as T;
export const $$ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => [...root.querySelectorAll(sel)] as T[];
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const short = (a?: string, n = 6) => (a ? `${a.slice(0, n)}…${a.slice(-4)}` : "—");
export const ago = (t: number) => {
  const s = Math.max(0, Math.round(Date.now() / 1000 - t));
  if (s < 60) return `${s}s ago`; if (s < 3600) return `${Math.floor(s / 60)}m ago`; if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};
export const clock = (t: number) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const fx = (v: number, dp = 4) => (isFinite(v) ? v.toFixed(dp) : "—");
export const sig = (v: number, dp = 4) => (isFinite(v) ? (v >= 0 ? "+" : "") + v.toFixed(dp) : "—");

export function toast(html: string, ms = 4200) {
  const t = document.createElement("div");
  t.className = "toast"; t.innerHTML = html;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

/** Tween a numeric text node for lively counters. */
const tweens = new WeakMap<HTMLElement, number>();
export function tween(el: HTMLElement | null, to: number, fmt: (v: number) => string, ms = 700) {
  if (!el) return;
  const from = Number(el.dataset.v ?? to);
  el.dataset.v = String(to);
  if (!isFinite(from) || from === to) { el.textContent = fmt(to); return; }
  const t0 = performance.now();
  cancelAnimationFrame(tweens.get(el) ?? 0);
  const step = (now: number) => {
    const k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);
    el.textContent = fmt(from + (to - from) * e);
    if (k < 1) tweens.set(el, requestAnimationFrame(step));
  };
  tweens.set(el, requestAnimationFrame(step));
}

export const KESTREL_SVG = `<svg viewBox="0 0 64 64"><defs><linearGradient id="kg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffb347"/><stop offset="1" stop-color="#ff5e1a"/></linearGradient></defs><path d="M4 30 C18 16 27 18 32 27 C37 18 46 16 60 30 C48 27 41 31 34.5 41 L32 53 L29.5 41 C23 31 16 27 4 30Z" fill="url(#kg)"/></svg>`;
