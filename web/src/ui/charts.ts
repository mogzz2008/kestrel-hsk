export interface Pt { t: number; v: number }
export interface Mark { t: number; v: number; kind: string; label: string }

export function lineChart(series: { pts: Pt[]; color: string; fill?: boolean }[], marks: Mark[] = [], opts: { w?: number; h?: number; fmt?: (v: number) => string } = {}) {
  const W = opts.w ?? 900, H = opts.h ?? 230, pl = 52, pr = 14, pt = 14, pb = 24;
  const all = series.flatMap((s) => s.pts);
  if (all.length < 2) return `<svg class="chart" viewBox="0 0 ${W} ${H}"><text x="${W / 2}" y="${H / 2}" text-anchor="middle">collecting data…</text></svg>`;
  const t0 = Math.min(...all.map((p) => p.t)), t1 = Math.max(...all.map((p) => p.t));
  let v0 = Math.min(...all.map((p) => p.v)), v1 = Math.max(...all.map((p) => p.v));
  if (v1 - v0 < 1e-9) { v0 -= 1; v1 += 1; }
  const pad = (v1 - v0) * 0.12; v0 -= pad; v1 += pad;
  const X = (t: number) => pl + ((t - t0) / Math.max(1, t1 - t0)) * (W - pl - pr);
  const Y = (v: number) => pt + (1 - (v - v0) / (v1 - v0)) * (H - pt - pb);
  const fmt = opts.fmt ?? ((v: number) => v.toFixed(3));
  let g = `<g class="grid">`;
  for (let i = 0; i <= 4; i++) { const v = v0 + ((v1 - v0) * i) / 4, y = Y(v); g += `<line x1="${pl}" x2="${W - pr}" y1="${y}" y2="${y}"/><text x="${pl - 6}" y="${y + 3}" text-anchor="end">${fmt(v)}</text>`; }
  for (let i = 0; i <= 3; i++) { const t = t0 + ((t1 - t0) * i) / 3; g += `<text x="${X(t)}" y="${H - 6}" text-anchor="middle">${new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</text>`; }
  g += `</g>`;
  let body = "";
  series.forEach((s, i) => {
    const pts = [...s.pts].sort((a, b) => a.t - b.t);
    // step-after line: NAV only changes at events
    const d = pts.map((p, j) => `${j ? "L" : "M"}${X(p.t).toFixed(1)},${Y(p.v).toFixed(1)}`).join(" ");
    if (s.fill) {
      body += `<defs><linearGradient id="gf${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".35"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient></defs>`;
      body += `<path class="area" d="${d} L${X(pts[pts.length - 1].t)},${H - pb} L${X(pts[0].t)},${H - pb} Z" fill="url(#gf${i})"/>`;
    }
    body += `<path class="ln draw" d="${d}" stroke="${s.color}" style="filter:drop-shadow(0 0 6px ${s.color}66)"/>`;
    const last = pts[pts.length - 1];
    body += `<circle cx="${X(last.t)}" cy="${Y(last.v)}" r="4.5" fill="${s.color}"><animate attributeName="r" values="4;7;4" dur="1.6s" repeatCount="indefinite"/></circle>`;
  });
  const colors: Record<string, string> = { arb: "#a78bfa", trade: "#ffb347", stop: "#ff4d6d", deposit: "#5b8cff" };
  for (const m of marks) {
    if (m.t < t0) continue;
    body += `<g class="mark" style="transform-origin:${X(m.t)}px ${Y(m.v)}px"><circle cx="${X(m.t)}" cy="${Y(m.v)}" r="5" fill="${colors[m.kind] ?? "#fff"}" stroke="#070b16" stroke-width="2"><title>${m.label}</title></circle></g>`;
  }
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${g}${body}</svg>`;
}

/** Semi-circular gauge, value in [-max, max] (bps). */
export function gauge(value: number, max: number, label: string, fmt: (v: number) => string) {
  const k = Math.max(-1, Math.min(1, value / max));
  const ang = Math.PI * (1 - (k + 1) / 2);
  const cx = 110, cy = 110, r = 88;
  const x = cx + r * Math.cos(ang), y = cy - r * Math.sin(ang);
  const col = Math.abs(k) > 0.66 ? "#ff7a1a" : Math.abs(k) > 0.25 ? "#ffb347" : "#2ee6c5";
  return `<div class="gauge"><svg viewBox="0 0 220 120">
    <defs><linearGradient id="gg" x1="0" x2="1"><stop offset="0" stop-color="#2ee6c5"/><stop offset=".5" stop-color="#5b8cff"/><stop offset="1" stop-color="#ff7a1a"/></linearGradient></defs>
    <path d="M22,110 A88,88 0 0 1 198,110" fill="none" stroke="rgba(255,255,255,.07)" stroke-width="14" stroke-linecap="round"/>
    <path d="M22,110 A88,88 0 0 1 198,110" fill="none" stroke="url(#gg)" stroke-width="3" stroke-linecap="round" opacity=".6"/>
    <line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="${col}" stroke-width="4" stroke-linecap="round" style="filter:drop-shadow(0 0 8px ${col});transition:all .8s"/>
    <circle cx="${cx}" cy="${cy}" r="7" fill="${col}"/></svg>
    <div class="val"><b style="color:${col}">${fmt(value)}</b><span>${label}</span></div></div>`;
}

export function spark(pts: number[], color = "#ffb347", w = 120, h = 30) {
  if (pts.length < 2) return "";
  const lo = Math.min(...pts), hi = Math.max(...pts), r = hi - lo || 1;
  const d = pts.map((v, i) => `${i ? "L" : "M"}${((i / (pts.length - 1)) * w).toFixed(1)},${(h - ((v - lo) / r) * h).toFixed(1)}`).join(" ");
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><path d="${d}" fill="none" stroke="${color}" stroke-width="1.8"/></svg>`;
}
