// Phosphor themes. "color" is the full vector-monitor palette; the others are monochrome tubes: every colour is
// mapped to the tube's hue by its brightness, so emphasis (intensity tiers) survives and rain bands still separate
// by hatch angle. Applied to the whole page as an SVG colour-matrix filter, and to captures pixel by pixel.
export const THEMES = {
  color: null,
  green: [0x33, 0xff, 0x66],   // P1 phosphor, Battlezone / Tektronix
  amber: [0xff, 0xb0, 0x00],   // P3
  white: [0xdf, 0xe8, 0xff],   // P4
  blue: [0x66, 0xa8, 0xff],
};
export const THEME_NAMES = Object.keys(THEMES);
const BOOST = 1.5;  // lift dim tiers so structure lines stay visible on a single-hue tube

// 3x3 matrix (row-major) mapping RGB to the tube colour by luminance, or null for full colour.
export function themeMatrix(name) {
  const c = THEMES[name]; if (!c) return null;
  const L = [0.3, 0.59, 0.11];
  return c.flatMap((v) => L.map((w) => (v / 255) * w * BOOST));
}

export function applyTheme(name) {
  const m = themeMatrix(name);
  const fe = document.getElementById('theme-matrix');
  if (!m) { document.body.style.filter = ''; return; }
  const rows = [0, 1, 2].map((r) => `${m[r * 3]} ${m[r * 3 + 1]} ${m[r * 3 + 2]} 0 0`);
  fe.setAttribute('values', `${rows.join(' ')} 0 0 0 1 0`);
  document.body.style.filter = 'url(#theme)';
}
