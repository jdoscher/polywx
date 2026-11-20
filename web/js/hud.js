// The HUD as an 80s operations console: one full-screen SVG (1920x1080 viewBox) drawn in vector lines with
// Share Tech Mono text on a character grid. Emphasis is by intensity tier, never by size; hue means one thing:
//   dim teal = structure (frames, axes, labels)   cyan = water   white = measured values, home
//   green / yellow / red = light / moderate / heavy rain, and OK / caution / failure
// Layout: header + alert strip on top, three columns (left panels, the map window, right panels), status rows below.
import { clamp, wallNow, wallParse } from './api.js';
import { Pen, textWidth, cell, wrap } from './draw.js';

const C = {
  frame: '#1d5566', label: '#4f97ad', value: '#e8f8ff', mid: '#a9c4cc', water: '#22bbdd',
  green: '#33ff66', yellow: '#ffee33', red: '#ff3344',
};
const T = 12;                    // the one body text size (cap height); headings use the same size in cyan
const ROW = 22;                  // row pitch
export const LAYOUT = {
  left: { x: 16, w: 420 }, map: { x: 448, y: 84, w: 1012, h: 908 }, right: { x: 1472, w: 432 }, top: 84, bottom: 992,
};
const LW = LAYOUT.left.w, RW = LAYOUT.right.w, EDGE = 16;
let LX = LAYOUT.left.x, RX = LAYOUT.right.x;

// Burn-in guard: swap the side columns (the map moves to stay between them). Returns the map window.
export function setSwap(swap) {
  LAYOUT.swap = swap;
  LX = LAYOUT.left.x = swap ? 1920 - EDGE - LW : EDGE;
  RX = LAYOUT.right.x = swap ? EDGE : 1920 - EDGE - RW;
  LAYOUT.map.x = swap ? EDGE + RW + 12 : EDGE + LW + 12;
  return LAYOUT.map;
}
const $ = (id) => document.getElementById(id);
const r0 = (v) => (v == null || Number.isNaN(v) ? '--' : String(Math.round(v)));
const pad2 = (n) => String(n).padStart(2, '0');
const t24 = (s) => { const m = /[T ](\d\d):(\d\d)/.exec(s || ''); return m ? `${m[1]}${m[2]}` : '----'; };
const cut = (str, width, size = T) => { let s = String(str); while (s && textWidth(s, size) > width) s = s.slice(0, -1); return s; };
const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (d) => (d == null ? '--' : COMPASS[Math.round(d / 45) % 8]);

// WMO weather codes as METAR-style abbreviations (outlook) and words (NOW).
const CODE = {
  0: 'SKC', 1: 'FEW', 2: 'SCT', 3: 'OVC', 45: 'FG', 48: 'FG', 51: '-DZ', 53: 'DZ', 55: '+DZ', 56: 'FZDZ', 57: 'FZDZ',
  61: '-RA', 63: 'RA', 65: '+RA', 66: 'FZRA', 67: 'FZRA', 71: '-SN', 73: 'SN', 75: '+SN', 77: 'SG', 80: '-SHRA',
  81: 'SHRA', 82: '+SHRA', 85: '-SHSN', 86: 'SHSN', 95: 'TS', 96: 'TSGR', 99: 'TSGR',
};
const WORD = {
  0: 'CLEAR', 1: 'MOSTLY CLEAR', 2: 'PARTLY CLOUDY', 3: 'OVERCAST', 45: 'FOG', 48: 'FREEZING FOG', 51: 'LIGHT DRIZZLE',
  53: 'DRIZZLE', 55: 'HEAVY DRIZZLE', 61: 'LIGHT RAIN', 63: 'RAIN', 65: 'HEAVY RAIN', 71: 'LIGHT SNOW', 73: 'SNOW',
  75: 'HEAVY SNOW', 80: 'SHOWERS', 81: 'SHOWERS', 82: 'HEAVY SHOWERS', 95: 'THUNDERSTORMS', 96: 'T-STORMS HAIL', 99: 'T-STORMS HAIL',
};
const wetColor = (code) => (code >= 95 || code === 65 || code === 82 || code === 75 ? C.red : code >= 63 && code !== 71 && code !== 80 ? C.yellow : code >= 51 ? C.green : C.value);

// A panel frame: chamfered corners, the title set into the top border (saves a row), optional dim note at right.
function frame(p, x, y, w, h, title, note = '') {
  const c = 8, tw = textWidth(title, T) + 12, nw = note ? textWidth(note, T) + 12 : 0;
  p.poly([[x + 14 + tw, y], [x + w - c - (nw ? 10 + nw : 0), y]], C.frame, 1.2, false);
  if (nw) p.poly([[x + w - c - 10, y], [x + w - c, y], [x + w, y + c]], C.frame, 1.2);
  p.poly([[x + 8, y], [x + c, y], [x, y + c], [x, y + h - c], [x + c, y + h], [x + w - c, y + h], [x + w, y + h - c], [x + w, y + c]], C.frame, 1.2);
  if (!nw) p.poly([[x + w - c, y], [x + w, y + c]], C.frame, 1.2);
  p.text(x + 20, y - T / 2, title, T, C.water);
  if (note) p.text(x + w - c - 4 - nw / 2, y - T / 2, note, T, C.label, { anchor: 'middle' });
}

// label ........ value  (label dim, value bright, right-aligned on the panel's value column)
function kv(p, x, y, w, label, value, color = C.value) {
  p.text(x, y, label, T, C.label);
  p.text(x + w, y, cut(value, w - textWidth(label, T) - 12), T, color, { anchor: 'end' });
}

// Small trend line over [x, x+w] for values vs a NOW index; marks the now point and the min/max.
function spark(p, x, y, w, h, vals, nowIdx, color = C.mid) {
  const v = vals.filter((q) => q != null && !Number.isNaN(q)); if (v.length < 2) return;
  const lo = Math.min(...v), hi = Math.max(...v), rng = hi - lo || 1;
  const X = (k) => x + (k / (vals.length - 1)) * w, Y = (q) => y + h - ((q - lo) / rng) * h;
  p.poly(vals.map((q, k) => [X(k), Y(q ?? lo)]), color, 1.1, false);
  p.line(X(nowIdx), y - 1, X(nowIdx), y + h + 1, C.frame, 1, false);
  if (vals[nowIdx] != null) p.rect(X(nowIdx) - 2, Y(vals[nowIdx]) - 2, 4, 4, C.value, 1.2, false);
}

export class Hud {
  constructor() { this.tz = 'UTC'; this.place = ''; this.station = ''; this.homeLevel = 0; this.motion = null; }

  tick() {
    const d = new Date();
    const v = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
      timeZone: this.tz, hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true,
    }).formatToParts(d).map((x) => [x.type, x.value]));
    const date = new Intl.DateTimeFormat('en-US', { timeZone: this.tz, weekday: 'short', day: '2-digit', month: 'short', year: '2-digit' }).format(d);
    const p = new Pen();
    p.poly([[30, 13], [38, 21], [30, 29], [22, 21], [30, 13]], C.water, 1.6);
    p.text(50, 15, 'POLYWX', T, C.water);
    p.text(150, 15, this.place, T, C.value);
    p.text(150 + textWidth(this.place, T) + 24, 15, this.station, T, C.label);
    const clock = `${v.hour}:${v.minute}:${v.second} ${v.dayPeriod}`;
    const cw = p.text(1904, 9, clock, 22, C.value, { anchor: 'end' });
    p.text(1904 - cw - 24, 15, date.replace(/,/g, '').toUpperCase(), T, C.label, { anchor: 'end' });
    p.line(16, 42, 1904, 42, C.frame, 1, false);
    $('hud-top').innerHTML = p.svg();
  }

  update(all) {
    this.all = all;
    this.tz = all.home?.tz || 'UTC';
    const S = all.sources || {}, Lb = all.labels || {};
    this.place = (Lb.name || '').toUpperCase();
    this.station = [Lb.obs_station, Lb.office && `NWS ${Lb.office}`].filter(Boolean).join('  ');
    this.tick();
    const om = S.openmeteo?.data || {};
    this.hourly = this.hourIndex(om);
    const p = new Pen();
    this.alertStrip(p, S.alerts?.data?.alerts || []);
    this.mapFrame(p);
    this.obs(p, S, om);
    this.sfc(p, S, om);
    this.astro(p, all);
    this.xsect(p, S.transect?.data?.points || [], Lb);
    this.trend(p, om);
    this.tideMarine(p, S, Lb);
    this.outlook(p, om, S);
    this.nws(p, S.forecast?.data?.periods || [], Lb);
    this.status(p, S, all.radar_ok);
    $('hud-main').innerHTML = p.svg();
  }

  // Index of the current hour in the hourly series (wall clock of the location).
  hourIndex(om) {
    const H = om.hourly; if (!H?.time) return { H: null, i: 0 };
    const now = wallNow(this.tz);
    let i = H.time.findIndex((t) => wallParse(t) > now - 3600e3);
    if (i < 0) i = H.time.length - 1;
    return { H, i };
  }

  dayIndex(om) {
    const now = wallNow(this.tz), days = om.daily?.time || [];
    const i = days.findIndex((d) => { const t = wallParse(`${d}T00:00`); return now >= t && now < t + 864e5; });
    return i < 0 ? 0 : i;
  }

  alertStrip(p, alerts) {
    const y = 54;
    if (!alerts.length) { p.text(EDGE + 4, y, 'NO ACTIVE ALERTS', T, C.label); return; }
    const warn = alerts.some((a) => /warning/i.test(a.event || '') || /severe|extreme/i.test(a.severity || ''));
    const col = warn ? C.red : C.yellow;
    const a = alerts[0], until = a.ends || a.expires;
    const day = until ? new Date(until).toLocaleDateString('en-US', { weekday: 'short', timeZone: this.tz }).toUpperCase() : '';
    const msg = `${(a.event || 'ALERT').toUpperCase()}${until ? `  UNTIL ${day} ${t24(until)}` : ''}${alerts.length > 1 ? `  +${alerts.length - 1} MORE` : ''}`;
    p.poly([[EDGE, y + 6], [EDGE + 8, y - 2], [EDGE + 16, y + 6], [EDGE + 8, y + 14], [EDGE, y + 6]], col, 1.6);
    p.text(EDGE + 26, y, msg, T, col);
    const desc = (a.description || '').replace(/\*/g, ' ').replace(/\s+/g, ' ').trim();
    const x2 = EDGE + 40 + textWidth(msg, T);
    p.text(x2, y, cut(desc.toUpperCase(), 1904 - x2), T, C.mid);
  }

  mapFrame(p) {
    const M = LAYOUT.map;
    frame(p, M.x - 4, M.y - 4, M.w + 8, M.h + 8, 'MAP', 'RINGS 10/25/50 MI');
  }

  // The map frame's bottom border: one entry per layer with its key, state and count, and the zoom.
  layers(info) {
    const p = new Pen(), M = LAYOUT.map, y = M.y + M.h + 4 - T / 2;
    const items = [
      ['W', 'RADAR', info.radar, null],
      ['A', 'AIR', info.on.air, info.counts.air],
      ['O', 'SPACE', info.on.space, info.counts.space],
      ['X', 'APRS', info.aprsEnabled === false ? null : info.on.aprs, info.counts.aprs],
      ['E', 'QUAKE', info.on.quakes, info.counts.quakes],
      ['I', 'FIRE', info.on.fires, info.counts.fires],
      ['+-', `${info.km} KM`, true, null],
      ['T', `TAGS ${info.tags.toUpperCase()}`, true, null],
      ['L', `LOC ${info.locIndex + 1}/${info.locCount}`, true, null],
    ];
    let x = M.x + 16;
    for (const [key, name, on, n] of items) {
      const txt = `${name}${on && n != null ? ` ${n}` : ''}`;
      const w = textWidth(key, T) + textWidth(txt, T) + cell(T) * 3;
      p.line(x - 6, y + T / 2, x + w - 6, y + T / 2, '#000', T + 6, false);  // blank the border under the text
      p.text(x, y, key, T, C.water);
      p.text(x + textWidth(key, T) + cell(T), y, txt, T, on == null ? C.frame : on ? C.value : C.label);
      x += w + cell(T);
    }
    $('hud-layers').innerHTML = p.svg();
  }

  obs(p, S, om) {
    const obs = S.obs?.data || {}, cur = om.current || {}, { H, i } = this.hourly;
    const x = LX, y = LAYOUT.top, w = LW, h = 246;
    const age = S.obs?.ok_at ? Math.round((Date.now() - Date.parse(obs.time || S.obs.ok_at)) / 60e3) : null;
    frame(p, x, y, w, h, `OBS ${obs.station || ''}`.trim(), obs.time ? `${t24(new Date(obs.time).toLocaleString('sv', { timeZone: this.tz }))} ${age}M` : '');
    const temp = obs.temp_f ?? cur.temperature_2m;
    const tw = p.text(x + 18, y + 22, r0(temp), 78, C.value);
    p.text(x + 26 + tw, y + 24, 'F', 22, C.label);
    const word = (obs.text || WORD[cur.weather_code] || '--').toUpperCase();
    p.text(x + 18, y + 116, cut(word, 250), T, wetColor(cur.weather_code));
    p.text(x + 18, y + 116 + ROW, this.rainEta(H, i, obs), T, C.value);
    const di = this.dayIndex(om), D = om.daily || {};
    const hiAt = this.extremeTime(H, D.time?.[di], 'max'), loAt = this.extremeTime(H, D.time?.[di], 'min');
    const rows = [
      ['FEELS', `${r0(cur.apparent_temperature)}`, 'DEW', `${r0(obs.dewpoint_f ?? H?.dew_point_2m?.[i])}`],
      ['HI', `${r0(D.temperature_2m_max?.[di])} ${hiAt}`, 'LO', `${r0(D.temperature_2m_min?.[di])} ${loAt}`],
      ['RH', `${r0(obs.humidity ?? cur.relative_humidity_2m)}%`, 'VIS', obs.visibility_mi != null ? `${obs.visibility_mi.toFixed(0)} MI` : '--'],
    ];
    rows.forEach(([a, b, c2, d2], k) => {
      const ry = y + 116 + ROW * (2 + k);
      kv(p, x + 18, ry, 180, a, b);
      kv(p, x + 220, ry, 180, c2, d2);
    });
    this.windScope(p, x + 330, y + 74, 52, cur);
  }

  // Battlezone-style radar scope for wind: a 16-gon with compass ticks, a bright radial toward where the wind
  // blows FROM (length = speed on a 0-40 mph scale), a dim extension to the gust.
  windScope(p, cx, cy, r, cur) {
    const ring = Array.from({ length: 17 }, (_, k) => { const a = k / 16 * 2 * Math.PI; return [cx + r * Math.sin(a), cy - r * Math.cos(a)]; });
    p.poly(ring, C.frame, 1.2, false);
    for (let k = 0; k < 8; k++) {
      const a = k / 8 * 2 * Math.PI, l = k % 2 ? 4 : 8;
      p.line(cx + r * Math.sin(a), cy - r * Math.cos(a), cx + (r - l) * Math.sin(a), cy - (r - l) * Math.cos(a), C.frame, 1.2, false);
    }
    p.text(cx, cy - r - 18, 'N', T, C.label, { anchor: 'middle' });
    const d = cur.wind_direction_10m, sp = cur.wind_speed_10m ?? 0, gu = cur.wind_gusts_10m ?? sp;
    if (d != null) {
      const a = d * Math.PI / 180, ls = clamp(sp / 40, 0.08, 1) * r, lg = clamp(gu / 40, 0, 1) * r;
      const pt = (l) => [cx + l * Math.sin(a), cy - l * Math.cos(a)];
      p.poly([[cx, cy], pt(ls)], C.value, 2);
      if (lg > ls) p.poly([pt(ls), pt(lg)], C.label, 1.2, true, '3 3');
    }
    p.text(cx, cy + r + 8, `${compass(d)} ${r0(sp)}G${r0(gu)}`, T, C.value, { anchor: 'middle' });
  }

  // Hour of today's max/min in the hourly series ("1400").
  extremeTime(H, day, kind) {
    if (!H || !day) return '';
    const idx = H.time.map((t, k) => [t, k]).filter(([t]) => t.startsWith(day));
    if (!idx.length) return '';
    const vals = idx.map(([, k]) => H.temperature_2m[k]);
    const best = kind === 'max' ? Math.max(...vals) : Math.min(...vals);
    return t24(idx[vals.indexOf(best)][0]);
  }

  // The glance line: is it raining at home and when does that change (model hourly, radar at home).
  rainEta(H, i, obs) {
    if (!H) return '';
    const wetNow = this.homeLevel > 0 || /rain|drizzle|shower|snow|storm/i.test(obs.text || '');
    const wet = (k) => (H.precipitation?.[k] ?? 0) >= 0.01 || (H.precipitation_probability?.[k] ?? 0) >= 50;
    for (let k = i + 1; k < Math.min(H.time.length, i + 25); k++) {
      if (wetNow && !wet(k)) return `RAIN ENDS ~${t24(H.time[k])}`;
      if (!wetNow && wet(k)) return `RAIN LIKELY ${t24(H.time[k])}  POP ${H.precipitation_probability?.[k] ?? '--'}%`;
    }
    return wetNow ? 'RAIN THROUGH NEXT 24H' : 'NO RAIN NEXT 24H';
  }

  // Surface table: label | value | 24h trend (-12h .. +12h) with the now point marked.
  sfc(p, S, om) {
    const obs = S.obs?.data || {}, cur = om.current || {}, { H, i } = this.hourly;
    const x = LX, y = LAYOUT.top + 258, w = LW, h = 262;
    frame(p, x, y, w, h, 'SURFACE', 'TREND -12H/+12H');
    const win = (key) => (H?.[key] ? Array.from({ length: 25 }, (_, k) => H[key][i - 12 + k] ?? null) : []);
    const presIn = (hpa) => (hpa == null ? null : hpa * 0.02953);
    const p3 = H?.pressure_msl ? (H.pressure_msl[i] - H.pressure_msl[i - 3]) * 0.02953 : null;
    const trend = p3 == null ? '' : `${p3 >= 0 ? '+' : ''}${p3.toFixed(2)}/3H`;
    const past24 = H?.precipitation ? H.precipitation.slice(Math.max(0, i - 23), i + 1).reduce((a, b) => a + (b || 0), 0) : null;
    const next24 = H?.precipitation ? H.precipitation.slice(i + 1, i + 25).reduce((a, b) => a + (b || 0), 0) : null;
    const uvPeak = H?.uv_index ? Math.max(...H.uv_index.slice(i, i + 12).map((q) => q ?? 0)) : null;
    const rows = [
      ['TEMP', `${r0(obs.temp_f ?? cur.temperature_2m)} F`, win('temperature_2m')],
      ['DEW', `${r0(obs.dewpoint_f)} F`, win('dew_point_2m')],
      ['WIND', `${compass(cur.wind_direction_10m)} ${r0(cur.wind_speed_10m)}G${r0(cur.wind_gusts_10m)}`, win('wind_speed_10m')],
      ['PRES', `${(obs.pressure_inhg ?? presIn(cur.pressure_msl))?.toFixed(2) ?? '--'} ${trend}`, win('pressure_msl')],
      ['CLOUD', `${r0(cur.cloud_cover)}%`, win('cloud_cover')],
      ['POP', `${H?.precipitation_probability?.[i] ?? '--'}%`, win('precipitation_probability')],
      ['RAIN 24/24', past24 == null ? '--' : `${past24.toFixed(2)}/${next24.toFixed(2)} IN`, win('precipitation')],
      ['UV', `${(cur.uv_index ?? 0).toFixed(1)} PK ${uvPeak == null ? '--' : uvPeak.toFixed(0)}`, win('uv_index')],
      ['FEELS', `${r0(cur.apparent_temperature)} F`, win('apparent_temperature')],
      ['VIS', obs.visibility_mi != null ? `${obs.visibility_mi.toFixed(0)} MI` : '--', []],
    ];
    rows.forEach(([lab, val, series], k) => {
      const ry = y + 20 + k * ROW;
      p.text(x + 18, ry, lab, T, C.label);
      p.text(x + 270, ry, cut(val, 196), T, C.value, { anchor: 'end' });
      if (series.length) spark(p, x + 284, ry, 118, T, series, 12);
    });
  }

  astro(p, all) {
    const A = all.astro || {}, td = A.today || {}, mo = A.moon || {};
    const x = LX, y = LAYOUT.top + 532, w = LW, h = 118;
    frame(p, x, y, w, h, 'ASTRO');
    const len = (a, b) => { const m = wallParse(b) - wallParse(a); return Number.isNaN(m) ? '--' : `${Math.floor(m / 3600e3)}:${pad2(Math.round(m / 60e3) % 60)}`; };
    const ph = { 'NEW MOON': 'NEW', 'WAXING CRESCENT': 'WXC', 'FIRST QUARTER': 'FQ', 'WAXING GIBBOUS': 'WXG', 'FULL MOON': 'FULL',
      'WANING GIBBOUS': 'WNG', 'LAST QUARTER': 'LQ', 'WANING CRESCENT': 'WNC' }[mo.phase] || (mo.phase || '--');
    const dd = (s) => (s ? new Date(`${s}T12:00:00Z`).toLocaleDateString('en-US', { day: '2-digit', month: 'short', timeZone: 'UTC' }).toUpperCase() : '--');
    const cols = [
      [['SR', t24(td.sunrise)], ['SS', t24(td.sunset)], ['GOLD', t24(td.golden_start)], ['DAY', len(td.sunrise, td.sunset)]],
      [['MR', t24(mo.rise)], ['MS', t24(mo.set)], ['MOON', `${ph} ${mo.illumination != null ? Math.round(mo.illumination * 100) : '--'}%`],
        ['FULL', dd(mo.next_full)]],
    ];
    cols.forEach((col, c) => col.forEach(([a, b], k) => kv(p, x + 18 + c * 202, y + 18 + k * ROW, 182, a, b)));
  }

  // Coast-to-desert cross-section: temperature polyline over the towns (bright), terrain profile underneath (dim).
  xsect(p, pts, Lb) {
    const x = LX, y = LAYOUT.top + 662, w = LW, h = LAYOUT.bottom - (LAYOUT.top + 662);
    frame(p, x, y, w, h, 'XSECT', (Lb.transect_title || 'COAST TO INLAND').toUpperCase());
    if (pts.length < 2) { p.text(x + 18, y + 24, 'NO DATA', T, C.label); return; }
    const x0 = x + 34, x1 = x + w - 34, X = (k) => x0 + (k / (pts.length - 1)) * (x1 - x0);
    const temps = pts.map((q) => q.temp_f), lo = Math.min(...temps), hi = Math.max(...temps);
    const ty0 = y + 42, ty1 = y + 108, TY = (v) => ty1 - ((v - lo) / (hi - lo || 1)) * (ty1 - ty0);
    const el = pts.map((q) => q.elevation_ft || 0), emax = Math.max(...el, 1), ey0 = y + h - 44, ey1 = y + h - 28;
    const EY = (v) => ey1 - (v / emax) * (ey1 - ey0);
    p.poly(pts.map((q, k) => [X(k), EY(el[k])]), C.frame, 1.2);
    p.poly(pts.map((q, k) => [X(k), TY(q.temp_f)]), C.value, 1.6);
    pts.forEach((q, k) => {
      p.text(X(k), TY(q.temp_f) - 20, r0(q.temp_f), T, C.value, { anchor: 'middle' });
      p.text(X(k), y + h - 22, String(q.name).slice(0, 3), T, C.label, { anchor: 'middle' });
    });
    p.text(x + w - 18, ey0 - 18, `${r0(emax)} FT`, T, C.frame, { anchor: 'end' });
  }

  // 48 hours in three strips on one time axis: temperature (white) with dew point (dim) and feels-like (dashed);
  // rain chance as strokes coloured by hourly amount; wind speed.
  trend(p, om) {
    const x = RX, y = LAYOUT.top, w = RW, h = 318;
    frame(p, x, y, w, h, 'NEXT 48H', 'T / DEW / FEELS');
    const { H, i } = this.hourly; if (!H) return;
    const idx = Array.from({ length: 49 }, (_, k) => i + k).filter((k) => k < H.time.length);
    const x0 = x + 44, x1 = x + w - 14, X = (k) => x0 + (k / (idx.length - 1)) * (x1 - x0);
    const temps = idx.map((k) => H.temperature_2m[k]), dews = idx.map((k) => H.dew_point_2m?.[k]), feels = idx.map((k) => H.apparent_temperature?.[k]);
    const all3 = [...temps, ...dews, ...feels].filter((v) => v != null);
    const lo = Math.floor(Math.min(...all3) / 5) * 5, hi = Math.ceil(Math.max(...all3) / 5) * 5;
    const a0 = y + 24, a1 = y + 150, Y = (v) => a1 - ((v - lo) / (hi - lo || 1)) * (a1 - a0);
    // range-frame axis: drawn only across the data, a tick every 5 F
    p.line(x0 - 6, Y(lo), x0 - 6, Y(hi), C.frame, 1, false);
    for (let v = lo; v <= hi; v += 5) {
      p.line(x0 - 10, Y(v), x0 - 6, Y(v), C.frame, 1, false);
      if ((v - lo) % 10 === 0) p.text(x0 - 14, Y(v) - T / 2, String(v), T, C.label, { anchor: 'end' });
    }
    // day breaks and the 6-hourly time axis
    const b0 = y + h - 22;
    idx.forEach((k, n) => {
      const hh = +H.time[k].slice(11, 13);
      if (hh === 0) p.poly([[X(n), a0 - 6], [X(n), b0]], C.frame, 1, false, '2 4');
      if (hh % 6 === 0) {
        // midnight ticks carry the day name instead of "00"
        const lab = hh ? pad2(hh) : new Date(`${H.time[k].slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }).toUpperCase();
        p.line(X(n), b0, X(n), b0 + 4, C.frame, 1, false);
        p.text(X(n), b0 + 6, lab, T, hh ? C.label : C.water, { anchor: 'middle' });
      }
    });
    p.line(x0, b0, x1, b0, C.frame, 1, false);
    p.poly(dews.map((v, n) => [X(n), Y(v ?? lo)]), C.label, 1.1, false);
    p.poly(feels.map((v, n) => [X(n), Y(v ?? lo)]), C.mid, 1.1, false, '4 3');
    p.poly(temps.map((v, n) => [X(n), Y(v)]), C.value, 1.8, false);
    const kMax = temps.indexOf(Math.max(...temps)), kMin = temps.indexOf(Math.min(...temps));
    for (const [n, dy] of [[kMax, -20], [kMin, 6]]) {
      p.rect(X(n) - 2, Y(temps[n]) - 2, 4, 4, C.value, 1.2, false);
      p.text(clamp(X(n), x0 + 30, x1 - 30), Y(temps[n]) + dy, `${r0(temps[n])} ${t24(H.time[idx[n]])}`, T, C.value, { anchor: 'middle' });
    }
    // POP strip
    const s0 = y + 168, s1 = y + 222;
    p.text(x + 10, s0 + 4, 'POP', T, C.label);
    p.line(x0, s1, x1, s1, C.frame, 1, false);
    idx.forEach((k, n) => {
      const pop = H.precipitation_probability?.[k] ?? 0, amt = H.precipitation?.[k] ?? 0;
      if (pop < 5) return;
      p.line(X(n), s1, X(n), s1 - (pop / 100) * (s1 - s0), amt >= 0.1 ? C.red : amt >= 0.02 ? C.yellow : C.green, 2, false);
    });
    const tot = idx.reduce((a, k) => a + (H.precipitation?.[k] ?? 0), 0);
    p.text(x1, s0 - 4, `${tot.toFixed(2)} IN`, T, tot > 0 ? C.value : C.label, { anchor: 'end' });
    // wind strip
    const w0 = y + 236, w1 = y + 272, ws = idx.map((k) => H.wind_speed_10m?.[k] ?? 0), wmax = Math.max(20, ...ws);
    p.text(x + 10, w0 + 4, 'WND', T, C.label);
    p.line(x0, w1, x1, w1, C.frame, 1, false);
    p.poly(ws.map((v, n) => [X(n), w1 - (v / wmax) * (w1 - w0)]), C.mid, 1.2, false);
    p.text(x1, w0 - 8, `MAX ${r0(Math.max(...ws))} MPH`, T, C.label, { anchor: 'end' });
  }

  tideMarine(p, S, Lb) {
    const x = RX, y = LAYOUT.top + 330, w = RW, h = 206;
    const td = S.tides?.data, mar = S.marine?.data?.current || {}, wt = S.water_temp?.data || {};
    frame(p, x, y, w, h, 'TIDE / MARINE', (Lb.tide_name || '').toUpperCase());
    const now = wallNow(this.tz), t0 = now - 6 * 3600e3, t1 = now + 30 * 3600e3;
    // one point every 2 hours whatever the feed's step (NOAA 6 min, model hourly): an angular curve
    const pts = [];
    for (const [s, v] of td?.curve || []) {
      const t = wallParse(s);
      if (t >= t0 && t <= t1 && (!pts.length || t - pts.at(-1)[0] >= 7140e3)) pts.push([t, v]);
    }
    if (pts.length >= 2) {
      const vs = pts.map((q) => q[1]), rg = Math.max(...vs) - Math.min(0, ...vs);
      const vmin = Math.min(0, ...vs) - rg * 0.35, vmax = Math.max(...vs) + rg * 0.3;  // room for H/L labels
      const x0 = x + 44, x1 = x + w - 14, a0 = y + 26, a1 = y + 106;
      const X = (t) => x0 + ((t - t0) / (t1 - t0)) * (x1 - x0), Y = (v) => a1 - ((v - vmin) / (vmax - vmin)) * (a1 - a0);
      p.poly([[x0, Y(0)], [x1, Y(0)]], C.frame, 1, false, '2 4');
      for (let t = Math.ceil(t0 / 21600e3) * 21600e3; t <= t1; t += 21600e3) {
        const hh = new Date(t).getUTCHours();
        p.line(X(t), a1 + 4, X(t), a1 + 8, C.frame, 1, false);
        if (hh === 0) p.poly([[X(t), a0], [X(t), a1 + 4]], C.frame, 1, false, '2 4');
        const lab = hh ? pad2(hh) : new Date(t + 43200e3).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }).toUpperCase();
        p.text(X(t), a1 + 10, lab, T, hh ? C.label : C.water, { anchor: 'middle' });
      }
      p.poly(pts.map(([t, v]) => [X(t), Y(v)]), C.water, 1.6);
      let nv = pts[0][1]; for (const [t, v] of pts) if (t <= now) nv = v;
      p.line(X(now), a0 - 4, X(now), a1 + 4, C.value, 1);
      p.poly([[X(now) - 5, Y(nv)], [X(now), Y(nv) - 5], [X(now) + 5, Y(nv)], [X(now), Y(nv) + 5], [X(now) - 5, Y(nv)]], C.value, 1.6);
      const hl = (td.hilo || []).map(([t, v, k]) => [wallParse(t), v, k, t]);
      for (const [t, v, k, s] of hl) if (t > t0 + 1800e3 && t < t1 - 1800e3) {
        p.text(clamp(X(t), x0 + 34, x1 - 34), clamp(k === 'H' ? Y(v) - 20 : Y(v) + 6, a0 - 4, a1 - T), `${k}${v.toFixed(1)} ${t24(s)}`, T, C.mid, { anchor: 'middle' });
      }
      const next = hl.find(([t]) => t > now);
      kv(p, x + 18, y + 136, w - 36, 'TIDE', `${nv.toFixed(1)} FT ${next?.[2] === 'H' ? 'RISING' : 'FALLING'}${next ? `  ${next[2]} ${next[1].toFixed(1)} ${t24(next[3])}` : ''}`, C.water);
    } else {
      p.text(x + 18, y + 40, 'NO TIDE DATA', T, C.label);
    }
    const water = wt.temp_f ?? mar.sea_surface_temperature;
    const wave = mar.wave_height != null ? `${mar.wave_height.toFixed(1)} FT ${r0(mar.wave_period)}S ${compass(mar.wave_direction)}` : '--';
    const swell = mar.swell_wave_height != null ? `${mar.swell_wave_height.toFixed(1)} FT ${r0(mar.swell_wave_period)}S ${compass(mar.swell_wave_direction)}` : '--';
    kv(p, x + 18, y + 136 + ROW, 190, 'WAVE', wave, C.water);
    kv(p, x + 226, y + 136 + ROW, 188, 'SWELL', swell, C.water);
    kv(p, x + 18, y + 136 + ROW * 2, 190, 'WATER', water != null ? `${r0(water)} F` : '--', C.water);
    kv(p, x + 226, y + 136 + ROW * 2, 188, 'SURF', (Lb.surf_name || '').slice(0, 14).toUpperCase() || '--', C.mid);
  }

  // Outlook: DAY | WX | POP | LO [shared scale bar] HI. One temperature scale for all rows.
  outlook(p, om, S) {
    const x = RX, y = LAYOUT.top + 548, w = RW, h = 206;
    frame(p, x, y, w, h, 'OUTLOOK');
    const D = om.daily; if (!D?.time) return;
    const i0 = this.dayIndex(om), idx = D.time.map((_, i) => i).slice(i0, i0 + 7);
    const lo = Math.floor(Math.min(...idx.map((i) => D.temperature_2m_min[i])) / 10) * 10;
    const hi = Math.ceil(Math.max(...idx.map((i) => D.temperature_2m_max[i])) / 10) * 10;
    const bx0 = x + 250, bx1 = x + w - 52, BX = (v) => bx0 + ((v - lo) / (hi - lo || 1)) * (bx1 - bx0);
    for (let v = lo; v <= hi; v += 10) {
      p.poly([[BX(v), y + 16], [BX(v), y + 18 + idx.length * ROW]], C.frame, 1, false, '1 5');
      p.text(BX(v), y + 4, String(v), T, C.frame, { anchor: 'middle' });
    }
    const now = S.obs?.data?.temp_f ?? om.current?.temperature_2m;
    idx.forEach((i, k) => {
      const ry = y + 22 + k * ROW;
      const dn = k === 0 ? 'TDY' : new Date(`${D.time[i]}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }).toUpperCase();
      const code = D.weather_code[i], pop = D.precipitation_probability_max?.[i];
      p.text(x + 18, ry, dn, T, k === 0 ? C.value : C.label);
      p.text(x + 70, ry, CODE[code] || '--', T, wetColor(code));
      p.text(x + 176, ry, pop >= 10 ? `${pop}%` : '', T, pop >= 60 ? C.value : C.mid, { anchor: 'end' });
      const a = D.temperature_2m_min[i], b = D.temperature_2m_max[i];
      p.text(BX(a) - 6, ry, r0(a), T, C.mid, { anchor: 'end' });
      p.poly([[BX(a), ry + 6], [BX(b), ry + 6]], C.value, 2);
      p.text(BX(b) + 6, ry, r0(b), T, C.value);
      if (k === 0 && now != null) p.poly([[BX(now), ry], [BX(now), ry + 12]], C.water, 1.6);
    });
  }

  nws(p, periods, Lb) {
    const x = RX, y = LAYOUT.top + 766, w = RW, h = LAYOUT.bottom - (LAYOUT.top + 766);
    frame(p, x, y, w, h, 'FORECAST', (Lb.forecast_src || '').toUpperCase());
    const maxLines = Math.floor((h - 18) / ROW);
    let n = 0;
    for (const pd of periods.slice(0, 4)) {
      // world forecasts name periods by date: show "THU DAY" / "THU NIGHT" instead
      const iso = /^\d{4}-\d\d-\d\d$/.test(pd.name || '');
      const name = iso ? `${new Date(`${pd.name}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' })} ${pd.isDaytime ? 'DAY' : 'NIGHT'}`.toUpperCase()
        : String(pd.name || '').toUpperCase();
      const body = pd.detailedForecast || `${pd.shortForecast || ''}. ${pd.isDaytime ? 'HIGH' : 'LOW'} ${pd.temperature ?? '--'}.`;
      const lines = wrap(`${name}: ${body}`, w - 36, T);
      for (const [k, line] of lines.entries()) {
        if (n >= maxLines) return;
        const ry = y + 18 + n * ROW;
        if (k === 0) {
          const nw = p.text(x + 18, ry, `${name}:`, T, C.water);
          p.text(x + 18 + nw + cell(T), ry, line.slice(name.length + 2), T, C.mid);
        } else p.text(x + 18, ry, line, T, C.mid);
        n++;
      }
    }
  }

  // Bottom rows: radar frame time, loop scrubber, legend and motion; then every source with age and state.
  status(p, S, radarOk) {
    const y = 1004, y2 = 1040;
    p.line(16, y - 4, 1904, y - 4, C.frame, 1, false);
    const names = { obs: 'OBS', forecast: 'FCST', openmeteo: 'MODEL', alerts: 'ALERTS', marine: 'MARINE', tides: 'TIDES', water_temp: 'WATER', transect: 'XSECT' };
    let sx = EDGE;
    for (const [k, n] of Object.entries(names)) {
      const s = S[k]; if (!s) continue;
      const age = s.ok_at ? Math.round((Date.now() - Date.parse(s.ok_at)) / 60e3) : null;
      const stale = age != null && s.interval && age * 60 > s.interval * 3 + 300;
      const state = s.error && !s.ok_at ? 'FAIL' : s.error || stale ? 'STALE' : 'OK';
      const col = state === 'OK' ? C.green : state === 'STALE' ? C.yellow : C.red;
      const ageTxt = age == null ? '--' : age < 120 ? `${age}M` : `${Math.round(age / 60)}H`;
      sx += p.text(sx, y2, n, T, C.label) + cell(T);
      sx += p.text(sx, y2, state, T, col) + cell(T);
      sx += p.text(sx, y2, ageTxt, T, C.mid) + cell(T) * 3;
    }
    if (!radarOk) p.text(1904, y2, 'RADAR FAIL', T, C.red, { anchor: 'end' });
    else p.text(1904, y2, 'RADAR OK', T, C.green, { anchor: 'end' });
    // radar legend at the right of the first status row
    let lx = 1904;
    for (const [lab, col, ang] of [['HVY', C.red, 0], ['MOD', C.yellow, 1], ['LT', C.green, 2]]) {
      lx -= p.text(lx, y, lab, T, C.label, { anchor: 'end' }) + 8;
      const bx = lx - 16;
      p.rect(bx, y, 16, 12, col, 1.2, false);
      if (ang === 0) { p.line(bx, y + 12, bx + 12, y, col, 1, false); p.line(bx + 4, y + 12, bx + 16, y, col, 1, false); p.line(bx, y, bx + 12, y + 12, col, 1, false); }
      if (ang === 1) { p.line(bx, y + 3, bx + 16, y + 12, col, 1, false); p.line(bx, y - 0, bx + 8, y + 5, col, 1, false); }
      if (ang === 2) p.line(bx + 4, y + 12, bx + 11, y, col, 1, false);
      lx = bx - 22;
    }
    if (this.motion) p.text(lx, y, `MOV ${this.motion.dir} ${this.motion.mph} MPH`, T, C.value, { anchor: 'end' });
  }

  // First status row, left: radar frame age and a scrubber, one tick per frame (current bright, newest bracketed).
  radarTime(t, idx, n) {
    const p = new Pen(), y = 1004;
    if (t) {
      const ago = Math.max(0, Math.round((Date.now() / 1000 - t) / 60));
      const local = new Intl.DateTimeFormat('en-GB', { timeZone: this.tz, hour: '2-digit', minute: '2-digit' }).format(new Date(t * 1000)).replace(':', '');
      const live = idx === n - 1;
      const wd = p.text(EDGE, y, `RADAR ${local} -${Math.floor(ago / 60)}:${pad2(ago % 60)}`, T, live ? C.green : C.value);
      const x0 = EDGE + wd + 20;
      for (let k = 0; k < n; k++) {
        const x = x0 + k * 10;
        p.line(x, y + (k === idx ? 0 : 4), x, y + 12, k === idx ? C.value : C.frame, k === idx ? 2 : 1.2, false);
      }
      const xb = x0 + (n - 1) * 10;
      p.poly([[xb - 4, y - 2], [xb - 4, y + 14]], C.label, 1, false); p.poly([[xb + 4, y - 2], [xb + 4, y + 14]], C.label, 1, false);
      if (live) p.text(xb + 14, y, 'LIVE', T, C.green);
    }
    $('hud-radar').innerHTML = p.svg();
  }
}
