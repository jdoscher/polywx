// The map in 80s vector-arcade style (Battlezone): everything is a line on black. Coastline, roads and borders,
// towns as wireframe markers, range rings and a gunsight on home, the rain front as moving 2-D outlines from the
// radar loop with a storm-motion arrow. Clipped to its own window (#mapwin) between the side columns.
import * as THREE from 'three';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { clamp, lerp } from './api.js';

// Colour vector monitors drove R, G, B on/off with a few intensity steps: 7 hues, 3 tiers. Hue = meaning
// (cyan water, white measured/home, green/yellow/red rain), tier = emphasis (bright live, normal, dim structure).
export const PAL = {
  bg: 0x000000, coast: 0x22bbdd, road: 0x0b3a44, border: 0x1d5566, state: 0x1d5566, ring: 0x1d5566,
  town: 0x9fb8c0, home: 0xffffff, motion: 0xffffff,
  rain: [0, 0x33ff66, 0x33ff66, 0xffee33, 0xff3344, 0xff3344], snow: [0, 0xccddff, 0xccddff, 0xffffff, 0xffffff, 0xffffff],
};
const dim = (hex, f) => new THREE.Color(hex).multiplyScalar(f).getHex();

export class Proj {
  constructor(lat0, lon0) { this.lat0 = lat0; this.lon0 = lon0; this.kx = 111.32 * Math.cos(lat0 * Math.PI / 180); this.ky = 110.574; }
  x(lon) { return (lon - this.lon0) * this.kx; }
  z(lat) { return -(lat - this.lat0) * this.ky; }
}

// Land/sea mask and bounds from the terrain grid (elevation itself is not drawn).
class Area {
  constructor(t) { this.n = t.n; this.half = t.half_km; this.elev = t.elev; }
  elevAt(x, z) {
    const n = this.n, f = (n - 1) / (2 * this.half);
    const gi = clamp((x + this.half) * f, 0, n - 1.0001), gj = clamp((z + this.half) * f, 0, n - 1.0001);
    const i = Math.floor(gi), j = Math.floor(gj), u = gi - i, v = gj - j, e = this.elev;
    return lerp(lerp(e[j * n + i], e[j * n + i + 1], u), lerp(e[(j + 1) * n + i], e[(j + 1) * n + i + 1], u), v);
  }
  inside(x, z, m = 0) { return Math.abs(x) <= this.half - m && Math.abs(z) <= this.half - m; }
}

const TOL = 1.4;  // km: how far a line may stray from its straight-run version (bigger = more angular)

const lineMat = (color, opacity = 1) => new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });

export class MapScene {
  constructor(el, labelsEl) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'low-power' });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);  // native pixels on a scaled desktop: crisp 1-px lines
    this.renderer.setClearColor(PAL.bg);
    el.appendChild(this.renderer.domElement);
    this.labels = new CSS2DRenderer({ element: labelsEl });

    this.scene = new THREE.Scene();
        this.camera = new THREE.PerspectiveCamera(38, 1, 0.5, 3000);
    this.target = new THREE.Vector3(0, 0, -4);
    this.camBase = new THREE.Vector3(0, 300, 175);
    this.el = el;

    this.world = new THREE.Group(); this.scene.add(this.world);
    this.wx = new THREE.Group(); this.scene.add(this.wx);
    this.frames = [];
    window.addEventListener('resize', () => this.resize());
    this.resize();
  }

  resize() {
    // The map draws only inside its window (#mapwin) between the side columns, like an arcade playfield.
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h); this.labels.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.target).addScaledVector(this.camBase.clone().sub(this.target), this.zoom || 1);
    this.camera.lookAt(this.target);
    this.render();
  }

  static dispose(group) {
    for (const o of [...group.children]) {
      group.remove(o);
      o.traverse?.((c) => { c.geometry?.dispose(); if (c.element) c.element.remove(); });
    }
  }

  build({ terrain, geo, home, label }) {
    MapScene.dispose(this.world); MapScene.dispose(this.wx);
    this.frames = [];
    this.proj = new Proj(home.lat, home.lon);
    this.area = new Area(terrain);
    this.buildRings();
    this.buildLines(geo);
    this.buildPlaces(geo, label);
    this.render();
  }

  // Range rings around home (dashed 12-gons, 10/25/50 mi) and the map square's edge, instead of a floor grid.
  buildRings() {
    const half = this.area.half;
    for (const mi of [10, 25, 50]) {
      const r = mi * 1.609, pts = [];
      for (let k = 0; k <= 12; k++) { const a = k / 12 * 2 * Math.PI + Math.PI / 12; pts.push(new THREE.Vector3(r * Math.cos(a), 0.02, r * Math.sin(a))); }
      const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts),
        new THREE.LineDashedMaterial({ color: PAL.ring, dashSize: 2, gapSize: 2 }));
      l.computeLineDistances(); this.world.add(l);
      const a = -Math.PI / 4;
      this.label(`${mi} MI`, 'ring', r * Math.cos(a), 0.02, r * Math.sin(a));
    }
    const e = [[-half, -half], [half, -half], [half, half], [-half, half], [-half, -half]].map(([x, z]) => new THREE.Vector3(x, 0, z));
    this.world.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(e), lineMat(PAL.ring)));
  }

  // [lon, lat] polylines as flat, angular line segments (simplified to straight runs), cut at the square's edge.
  flat(lines, y) {
    const P = this.proj, A = this.area, out = [], verts = [];
    for (const line of lines || []) {
      let run = [];
      const flush = () => {
        const s = simplify(run, TOL);
        for (let k = 0; k < s.length - 1; k++) out.push(s[k][0], y, s[k][1], s[k + 1][0], y, s[k + 1][1]);
        if (s.length > 1) for (const [x, z] of s) verts.push(x, y, z);
        run = [];
      };
      for (const [lon, lat] of line) {
        const x = P.x(lon), z = P.z(lat);
        if (A.inside(x, z)) run.push([x, z]); else flush();
      }
      flush();
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    g.userData.verts = verts;
    return g;
  }

  buildLines(geo) {
    const add = (lines, y, color, opacity, dashed = false, dots = false) => {
      const m = dashed
        ? new THREE.LineDashedMaterial({ color, transparent: true, opacity, dashSize: 1.5, gapSize: 1.2 })
        : lineMat(color, opacity);
      const g = this.flat(lines, y), l = new THREE.LineSegments(g, m);
      if (dashed) l.computeLineDistances();
      this.world.add(l);
      if (dots) this.world.add(beamDots(g.userData.verts, color));
      return l;
    };
    add(geo.roads, 0.05, PAL.road, 1);
    add(geo.state, 0.06, PAL.state, 1, true);
    add(geo.border, 0.06, PAL.border, 1, true);
    add(geo.lakes, 0.08, PAL.coast, 1, false, true);
    add(geo.coast, 0.08, PAL.coast, 1, false, true);
  }

  label(text, cls, x, y, z) {
    const el = document.createElement('div'); el.className = `lbl ${cls}`; el.textContent = text;
    const o = new CSS2DObject(el); o.center.set(0, 0.5); o.position.set(x, y, z); this.world.add(o); return o;
  }

  // Towns: wireframe diamonds with name (and temperature, when the transect has the town). No airport codes.
  buildPlaces(geo, homeLabel) {
    const P = this.proj, A = this.area;
    const diamond = new THREE.EdgesGeometry(new THREE.OctahedronGeometry(0.9, 0));
    const townMat = lineMat(PAL.town);
    this.townLabels = [];
    for (const [name, lat, lon] of geo.towns || []) {
      const x = P.x(lon), z = P.z(lat); if (!A.inside(x, z, 4)) continue;
      const m = new THREE.LineSegments(diamond, townMat); m.position.set(x, 0.3, z); this.world.add(m);
      this.townLabels.push([name, this.label(name, '', x, 0.3, z)]);
    }
    // home: a Battlezone gunsight in bright white, a gapped cross inside corner brackets
    const W = lineMat(PAL.home), r = 3.2, g = 1.0, b = 1.4, segs = [
      [-r, 0, -g, 0], [g, 0, r, 0], [0, -r, 0, -g], [0, g, 0, r],
      [-r, -r, -r + b, -r], [-r, -r, -r, -r + b], [r, -r, r - b, -r], [r, -r, r, -r + b],
      [-r, r, -r + b, r], [-r, r, -r, r - b], [r, r, r - b, r], [r, r, r, r - b]];
    const pts = segs.flatMap(([x0, z0, x1, z1]) => [x0, 0.3, z0, x1, 0.3, z1]);
    const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.world.add(new THREE.LineSegments(gg, W));
    this.world.add(beamDots(pts, PAL.home));
    this.label(homeLabel, 'home', r + 0.6, 0.3, -r);
  }

  // Town temperatures from the coast-to-desert transect, matched by name ("OCEANSIDE 63").
  setTownTemps(points) {
    const t = new Map((points || []).map((p) => [String(p.name).toUpperCase(), p.temp_f]));
    for (const [name, o] of this.townLabels || []) {
      const v = t.get(name.toUpperCase());
      o.element.textContent = v == null ? name : `${name} ${Math.round(v)}`;
    }
    this.render();
  }

  // Radar loop -> 2-D outlines of the rain front, like contour lines: light (any echo), moderate and heavy, each a
  // closed line on the map. The level field is smoothed first so fronts read as shapes, not pixel stairs. Every frame
  // of the loop is built once here; showFrame() just swaps which one is visible, so the front moves across the map.
  setRadar(frames) {
    MapScene.dispose(this.wx);
    this.frames = [];
    for (const fr of frames || []) {
      const g = new THREE.Group(); g.visible = false; g.userData.t = fr.t;
      for (const [segs, color] of rainVectors(fr.rows, this.area.half, TOL)) {
        const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(segs, 3));
        g.add(new THREE.LineSegments(geo, lineMat(color)));
        if (segs.verts) g.add(beamDots(segs.verts, color));
      }
      this.wx.add(g); this.frames.push(g);
    }
    this.motion = stormMotion(frames || [], this.area.half);
    if (this.motion) this.wx.add(this.motionArrow(this.motion));
    this.showFrame(this.frames.length - 1);
    return this.motion;
  }

  // One arrow from the echo centroid showing 30 minutes of travel, labelled "MOV NE 18 MPH".
  motionArrow(m) {
    const g = new THREE.Group(), x0 = m.x, z0 = m.z, x1 = x0 + m.vx * 0.5, z1 = z0 + m.vz * 0.5;
    const a = Math.atan2(z1 - z0, x1 - x0), hl = 3;
    const pts = [x0, 0.4, z0, x1, 0.4, z1,
      x1, 0.4, z1, x1 - hl * Math.cos(a - 0.45), 0.4, z1 - hl * Math.sin(a - 0.45),
      x1, 0.4, z1, x1 - hl * Math.cos(a + 0.45), 0.4, z1 - hl * Math.sin(a + 0.45)];
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    g.add(new THREE.LineSegments(geo, lineMat(PAL.motion)));
    g.add(beamDots(pts, PAL.motion));
    const el = document.createElement('div'); el.className = 'lbl motion'; el.textContent = `MOV ${m.dir} ${m.mph} MPH`;
    const o = new CSS2DObject(el); o.center.set(0, 0.5); o.position.set(x1, 0.4, z1); g.add(o);
    return g;
  }

  showFrame(i) {
    this.frames.forEach((g, k) => { g.visible = k === i; });
    this.render();
    return this.frames[i]?.userData.t;
  }

  // Zoom: 1 = the whole 280 km square; smaller moves the camera in toward home.
  setZoom(z) {
    this.zoom = z;
    this.camera.position.copy(this.target).addScaledVector(this.camBase.clone().sub(this.target), z);
    this.camera.lookAt(this.target);
    this.render();
  }

  setRadarVisible(v) { this.wx.visible = v; this.render(); }

  radarBBox() {
    const P = this.proj, half = this.area.half;
    return [P.lon0 - half / P.kx, P.lon0 + half / P.kx, P.lat0 - half / P.ky, P.lat0 + half / P.ky];
  }

  // Draw only when something changed (build, radar step, resize).
  render() {
    if (!this.proj) return;
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  }
}

// Vector-style rain for one radar frame: angular outlines (contour loops simplified to straight runs) plus slant
// hatching inside, so it's clear which side of a line is wet. Each band gets its own pattern:
// light = wide 60-degree slant, moderate = 30-degree counter-slant, heavy = crosshatch, snow = wide counter-slant.
// Returns [[segments, colour], ...].
function rainVectors(rows, half, tol) {
  const h = rows.length, w = rows[0]?.length || 0, W = w + 2, H = h + 2;
  const rain = new Float32Array(W * H), snow = new Float32Array(W * H);  // padded with zeros so outlines close
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const c = rows[j].charCodeAt(i), k = (j + 1) * W + i + 1;
    if (c >= 49 && c <= 53) rain[k] = c - 48;
    else if (c >= 98 && c <= 102) snow[k] = c - 97;  // 'b'..'f' = snow 1..5
  }
  const cell = (i, j) => [-half + (i - 0.5) * (2 * half / w), -half + (j - 0.5) * (2 * half / h)];
  const fr = blur(rain, W, H), fs = blur(snow, W, H);
  const loops = (f, iso) => chain(marching(f, W, H, iso, cell)).map((l) => simplify(l, tol)).filter((l) => l.length >= 4);
  const L = loops(fr, 0.6), M = loops(fr, 2.5), X = loops(fr, 4.0), S = loops(fs, 0.6);
  const out = [];
  const push = (segs, color) => { if (segs.length) out.push([segs, color]); };
  // outlines bright, hatching at the dim tier; each band its own angle so they separate without colour
  for (const [ls, color] of [[L, PAL.rain[1]], [M, PAL.rain[3]], [X, PAL.rain[5]], [S, PAL.snow[3]]]) push(outline(ls), color);
  push(hatch(L, M, half, 7, Math.tan(Math.PI / 3)), dim(PAL.rain[1], 0.5));
  push(hatch(M, X, half, 3.5, -Math.tan(Math.PI / 6)), dim(PAL.rain[3], 0.55));
  push([...hatch(X, [], half, 2.5, 1), ...hatch(X, [], half, 2.5, -1)], dim(PAL.rain[5], 0.6));
  push(hatch(S, [], half, 7, -Math.tan(Math.PI / 3)), dim(PAL.snow[3], 0.5));
  return out;
}

const Y_WX = 0.15;

function outline(loops) {
  const out = [], verts = [];
  for (const l of loops) {
    for (let k = 0; k < l.length - 1; k++) out.push(l[k][0], Y_WX, l[k][1], l[k + 1][0], Y_WX, l[k + 1][1]);
    for (const [x, z] of l) verts.push(x, Y_WX, z);
  }
  out.verts = verts;
  return out;
}

// Vector-monitor beam dwell: a slightly brighter dot at every vertex of a line.
function beamDots(verts, color) {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  const c = new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.45);
  return new THREE.Points(g, new THREE.PointsMaterial({ color: c, size: 2.5 * (window.devicePixelRatio || 1), sizeAttenuation: false }));
}

// Join marching-squares segments into closed loops of [x, z] points (first point repeated at the end).
function chain(segs) {
  const key = (p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
  const at = new Map();
  segs.forEach((s, i) => { for (const p of s) { const k = key(p); (at.get(k) || at.set(k, []).get(k)).push(i); } });
  const used = new Uint8Array(segs.length), loops = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const loop = [segs[i][0], segs[i][1]];
    for (;;) {
      const end = loop[loop.length - 1], next = (at.get(key(end)) || []).find((k) => !used[k]);
      if (next === undefined) break;
      used[next] = 1;
      const s = segs[next];
      loop.push(key(s[0]) === key(end) ? s[1] : s[0]);
    }
    loops.push(loop);
  }
  return loops;
}

// Douglas-Peucker: drop points closer than tol (km) to the straight run between their neighbours.
export function simplify(pts, tol) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, az] = pts[a], [bx, bz] = pts[b], dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
    let best = -1, bi = -1;
    for (let k = a + 1; k < b; k++) {
      const [px, pz] = pts[k];
      let d;
      if (L2 < 1e-9) d = Math.hypot(px - ax, pz - az);
      else { const t = clamp(((px - ax) * dx + (pz - az) * dz) / L2, 0, 1); d = Math.hypot(px - ax - t * dx, pz - az - t * dz); }
      if (d > best) { best = d; bi = k; }
    }
    if (best > tol) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, k) => keep[k]);
}

// Hatch lines z = dir*x + c (dir = slope) every `gap` km apart, drawn inside polygons `inner` but outside `minus`
// (even-odd rule along each line).
function hatch(inner, minus, half, gap, dir) {
  if (!inner.length) return [];
  const out = [], span = half * (1 + Math.abs(dir)), step = gap * Math.sqrt(1 + dir * dir);
  const cuts = (loops, c) => {  // parameters t (x along the line) where line z = dir*x + c crosses the loops
    const ts = [];
    for (const l of loops) for (let k = 0; k < l.length - 1; k++) {
      const [x0, z0] = l[k], [x1, z1] = l[k + 1];
      const f0 = z0 - dir * x0 - c, f1 = z1 - dir * x1 - c;
      if ((f0 < 0) !== (f1 < 0)) ts.push(x0 + (x1 - x0) * (f0 / (f0 - f1)));
    }
    ts.sort((a, b) => a - b);
    const iv = [];
    for (let k = 0; k + 1 < ts.length; k += 2) iv.push([ts[k], ts[k + 1]]);
    return iv;
  };
  for (let c = -span; c <= span; c += step) {
    let iv = cuts(inner, c);
    if (!iv.length) continue;
    const sub = minus.length ? cuts(minus, c) : [];
    for (const [a, b] of sub) iv = iv.flatMap(([p, q]) => (b <= p || a >= q ? [[p, q]] : [[p, a], [b, q]].filter(([u, v]) => v - u > 0.05)));
    for (const [a, b] of iv) out.push(a, Y_WX, dir * a + c, b, Y_WX, dir * b + c);
  }
  return out;
}

// 3x3 box blur, twice: contours then follow the shape of the front rather than each radar pixel.
function blur(src, W, H) {
  let a = src;
  for (let pass = 0; pass < 2; pass++) {
    const b = new Float32Array(W * H);
    for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
      let s = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) s += a[(j + dj) * W + i + di];
      b[j * W + i] = s / 9;
    }
    a = b;
  }
  return a;
}

// Marching squares: segments [[x, z], [x, z]] where field f crosses iso. cell(i, j) maps grid to scene km.
function marching(f, W, H, iso, cell) {
  const out = [];
  const pt = (i0, j0, i1, j1) => {
    const a = f[j0 * W + i0], b = f[j1 * W + i1], t = (iso - a) / (b - a || 1e-6);
    const [x0, z0] = cell(i0, j0), [x1, z1] = cell(i1, j1);
    return [x0 + (x1 - x0) * t, z0 + (z1 - z0) * t];
  };
  for (let j = 0; j < H - 1; j++) for (let i = 0; i < W - 1; i++) {
    const v = [f[j * W + i], f[j * W + i + 1], f[(j + 1) * W + i + 1], f[(j + 1) * W + i]];
    const k = (v[0] >= iso ? 8 : 0) | (v[1] >= iso ? 4 : 0) | (v[2] >= iso ? 2 : 0) | (v[3] >= iso ? 1 : 0);
    if (k === 0 || k === 15) continue;
    const T = () => pt(i, j, i + 1, j), R = () => pt(i + 1, j, i + 1, j + 1), B = () => pt(i, j + 1, i + 1, j + 1), L = () => pt(i, j, i, j + 1);
    const centre = (v[0] + v[1] + v[2] + v[3]) / 4 >= iso;
    const pairs = {
      1: [[L, B]], 2: [[B, R]], 3: [[L, R]], 4: [[T, R]], 6: [[T, B]], 7: [[L, T]], 8: [[L, T]], 9: [[T, B]],
      11: [[T, R]], 12: [[L, R]], 13: [[B, R]], 14: [[L, B]],
      5: centre ? [[L, T], [B, R]] : [[L, B], [T, R]], 10: centre ? [[L, B], [T, R]] : [[L, T], [B, R]],
    }[k];
    for (const [p, q] of pairs) out.push([p(), q()]);
  }
  return out;
}

// Storm motion from the radar loop: the echo centroid within 100 km of home, now vs 30 min earlier (frames are
// ~10 min apart). Returned only when the three 10-minute steps agree in direction, so a noisy loop shows nothing.
function stormMotion(frames, half) {
  if (frames.length < 4) return null;
  const cen = (rows) => {
    const h = rows.length, w = rows[0].length;
    let n = 0, sx = 0, sz = 0;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      const c = rows[j].charCodeAt(i); if (c === 48) continue;
      const x = -half + (i + 0.5) * 2 * half / w, z = -half + (j + 0.5) * 2 * half / h;
      if (x * x + z * z > 100 * 100) continue;
      n++; sx += x; sz += z;
    }
    return n > 40 ? [sx / n, sz / n, n] : null;
  };
  const cs = frames.slice(-4).map((f) => cen(f.rows));
  if (cs.some((c) => !c)) return null;
  const dt = (frames.at(-1).t - frames.at(-4).t) / 3600; if (dt <= 0) return null;
  const steps = [1, 2, 3].map((k) => [cs[k][0] - cs[k - 1][0], cs[k][1] - cs[k - 1][1]]);
  const ang = steps.map(([x, z]) => Math.atan2(z, x));
  const spread = Math.max(...ang.map((a) => Math.abs(Math.atan2(Math.sin(a - ang[0]), Math.cos(a - ang[0])))));
  const vx = (cs[3][0] - cs[0][0]) / dt, vz = (cs[3][1] - cs[0][1]) / dt, kmh = Math.hypot(vx, vz);
  if (spread > Math.PI / 4 || kmh < 5 || kmh > 150) return null;
  const brg = (Math.atan2(vx, -vz) * 180 / Math.PI + 360) % 360;  // toward, from north
  const dir = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(brg / 45) % 8];
  return { x: cs[3][0], z: cs[3][1], vx, vz, dir, mph: Math.round(kmh / 1.609) };
}

// Echo level (0-5, snow folded in) at home in a frame's rows.
export function levelAtHome(rows) {
  if (!rows?.length) return 0;
  const c = rows[Math.floor(rows.length / 2)].charCodeAt(Math.floor(rows[0].length / 2));
  return c >= 49 && c <= 53 ? c - 48 : c >= 98 && c <= 102 ? c - 97 : 0;
}
