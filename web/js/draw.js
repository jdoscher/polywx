// HUD drawing helpers. Lines are vector-style (straight segments with a brighter "beam dwell" dot at every vertex,
// like a real vector monitor); text is a real font (Share Tech Mono) for readability.

export const FONT = 'ShareTechMono';
const CAP = 0.72;  // Share Tech Mono cap height as a fraction of the font size
const SCALE = 1.15;  // all HUD text a little larger than its nominal cap height, for reading across a room

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ctx = document.createElement('canvas').getContext('2d');

// Width in px of str at cap height `size`.
export function textWidth(str, size, spacing = 0) {
  const px = size * SCALE / CAP;
  ctx.font = `${px}px ${FONT}`;
  const s = String(str ?? '').toUpperCase();
  return ctx.measureText(s).width + Math.max(0, s.length - 1) * spacing * px;
}

const hex2 = (n) => n.toString(16).padStart(2, '0');
export function brighten(hex, f = 0.45) {  // mix toward white, for the beam dots
  const v = parseInt(hex.slice(1), 16), r = v >> 16, g = (v >> 8) & 255, b = v & 255;
  return `#${hex2(Math.round(r + (255 - r) * f))}${hex2(Math.round(g + (255 - g) * f))}${hex2(Math.round(b + (255 - b) * f))}`;
}

export class Pen {
  constructor() { this.lines = new Map(); this.dots = new Map(); this.extra = ''; }

  // A polyline. dots: mark every vertex with a beam-dwell dot.
  poly(pts, color, w = 1.4, dots = true, dash = '') {
    if (pts.length < 2) return this;
    const k = `${color}|${w}|${dash}`;
    this.lines.set(k, (this.lines.get(k) || '') + `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}`);
    if (dots) {
      const dk = `${brighten(color)}|${(w * 1.7).toFixed(2)}`;
      this.dots.set(dk, (this.dots.get(dk) || '') + pts.map(([x, y]) => `M${x.toFixed(1)} ${y.toFixed(1)}h0`).join(''));
    }
    return this;
  }

  line(x0, y0, x1, y1, color, w, dots) { return this.poly([[x0, y0], [x1, y1]], color, w, dots); }

  rect(x, y, w, h, color, lw, dots) { return this.poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], color, lw, dots); }

  // Text with its cap top at y and cap height `size`. anchor: start | middle | end. Returns the width.
  text(x, y, str, size, color, { anchor = 'start', spacing = 0 } = {}) {
    const s = String(str ?? '').toUpperCase(), px = size * SCALE / CAP, wd = textWidth(s, size, spacing);
    const x0 = anchor === 'middle' ? x - wd / 2 : anchor === 'end' ? x - wd : x;
    this.extra += `<text x="${x0.toFixed(1)}" y="${(y + size * SCALE).toFixed(1)}" font-family="${FONT}" font-size="${px.toFixed(1)}" ` +
      `letter-spacing="${(spacing * px).toFixed(2)}" fill="${color}">${esc(s)}</text>`;
    return wd;
  }

  svg() {
    let out = '';
    for (const [k, d] of this.lines) {
      const [c, w, dash] = k.split('|');
      out += `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="miter" stroke-linecap="butt"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
    }
    for (const [k, d] of this.dots) {
      const [c, w] = k.split('|');
      out += `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="square"/>`;
    }
    return out + this.extra;
  }
}

// Width of one character cell (Share Tech Mono is monospaced) at cap height `size`.
export const cell = (size) => textWidth('00', size) - textWidth('0', size);

// Greedy word wrap into lines no wider than `width` at `size`.
export function wrap(str, width, size) {
  const out = [];
  let line = '';
  for (const w of String(str ?? '').toUpperCase().split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${w}` : w;
    if (textWidth(next, size) <= width || !line) line = next; else { out.push(line); line = w; }
  }
  if (line) out.push(line);
  return out;
}
