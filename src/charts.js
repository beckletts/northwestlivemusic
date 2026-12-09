'use strict';

/*
 * Tiny server-side SVG bar charts for the admin stats page (no client-side JS, CSP-safe).
 * Single series, one hue (the site accent). Thin bars with a 2px gap, 4px rounded tops
 * anchored to the baseline, recessive gridlines, and a hover tooltip (<title>) on a
 * hit area larger than the bar. Each chart is paired with a table view in the page.
 */

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => Number(n).toLocaleString('en-GB');

/** A "nice" axis maximum and step: 1, 2 or 5 × 10^n. */
function niceScale(max, ticks = 4) {
  if (max <= 0) return { top: ticks, step: 1 };
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const niceStep = Math.max(1, step);
  return { top: Math.ceil(max / niceStep) * niceStep, step: niceStep };
}

/** Rounded-top bar path: 4px radius on the data end, square on the baseline. */
function barPath(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  if (h <= 0) return '';
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * Vertical bars over time.
 * points: [{ label: 'Mon 3 Nov', short: '3 Nov', value: 12, tip: 'optional extra line' }]
 */
function columnChart(points, { height = 220, title = '' } = {}) {
  const W = 1100; // drawn at roughly this width in a full-width card, so text stays ~13px
  const H = height;
  const m = { top: 12, right: 8, bottom: 26, left: 40 };
  const iw = W - m.left - m.right;
  const ih = H - m.top - m.bottom;
  const max = Math.max(0, ...points.map((p) => p.value));
  const { top, step } = niceScale(max);
  const slot = iw / Math.max(1, points.length);
  const gap = Math.min(2 + slot * 0.25, 10);
  const bw = Math.max(1, slot - gap);
  const y = (v) => m.top + ih - (v / top) * ih;

  let grid = '';
  for (let v = 0; v <= top; v += step) {
    grid += `<line x1="${m.left}" x2="${W - m.right}" y1="${y(v)}" y2="${y(v)}" class="ch-grid${v === 0 ? ' ch-base' : ''}"/>`;
    grid += `<text x="${m.left - 8}" y="${y(v) + 4}" class="ch-tick" text-anchor="end">${fmt(v)}</text>`;
  }
  // Label the first, last and a few evenly spaced bars so labels never collide.
  const every = Math.max(1, Math.ceil(points.length / 7));
  let bars = '';
  points.forEach((p, i) => {
    const x = m.left + i * slot + gap / 2;
    const h = (p.value / top) * ih;
    const tip = `${p.label}: ${fmt(p.value)}${p.tip ? `\n${p.tip}` : ''}`;
    bars += `<g class="ch-bar"><title>${esc(tip)}</title>`
      + `<rect x="${m.left + i * slot}" y="${m.top}" width="${slot}" height="${ih}" class="ch-hit"/>`
      + (p.value > 0 ? `<path d="${barPath(x, y(p.value), bw, h)}" class="ch-fill"/>` : '')
      + '</g>';
    const last = points.length - 1;
    if (i % every === 0 || (i === last && last % every >= every / 2)) {
      bars += `<text x="${x + bw / 2}" y="${H - 8}" class="ch-tick" text-anchor="middle">${esc(p.short || p.label)}</text>`;
    }
  });
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(title)}">${grid}${bars}</svg>`;
}

/**
 * Horizontal bars for categories, with the value written at the end of each bar.
 * rows: [{ label: 'Bands / Artists', value: 40 }]
 */
function barList(rows, { title = '' } = {}) {
  const W = 520; // drawn at roughly this width in a half-width card, so text stays ~13px
  const rowH = 30;
  const labelW = 140;
  const valueW = 56;
  const H = rows.length * rowH + 4;
  const max = Math.max(1, ...rows.map((r) => r.value));
  const iw = W - labelW - valueW;
  let out = '';
  rows.forEach((r, i) => {
    const yy = i * rowH + 4;
    const w = (r.value / max) * iw;
    const bh = 16;
    const by = yy + (rowH - bh) / 2 - 2;
    out += `<g class="ch-bar"><title>${esc(`${r.label}: ${fmt(r.value)}`)}</title>`
      + `<rect x="0" y="${yy - 2}" width="${W}" height="${rowH}" class="ch-hit"/>`
      + `<text x="${labelW - 12}" y="${by + 12}" class="ch-label" text-anchor="end">${esc(r.label)}</text>`
      + `<line x1="${labelW}" x2="${labelW}" y1="${yy - 2}" y2="${yy + rowH - 2}" class="ch-grid ch-base"/>`
      + (w > 0 ? `<path d="M${labelW},${by}H${labelW + w - Math.min(4, w)}Q${labelW + w},${by} ${labelW + w},${by + Math.min(4, w)}V${by + bh - Math.min(4, w)}Q${labelW + w},${by + bh} ${labelW + w - Math.min(4, w)},${by + bh}H${labelW}Z" class="ch-fill"/>` : '')
      + `<text x="${labelW + w + 8}" y="${by + 12}" class="ch-value">${fmt(r.value)}</text></g>`;
  });
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="${esc(title)}">${out}</svg>`;
}

module.exports = { columnChart, barList, niceScale };
