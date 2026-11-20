// Map layers on top of the weather, each switched on and off on its own (saved in the shared state):
//   air (a)     aircraft from ADS-B: a chevron along the track, a short trail, callsign + flight level (8 nearest
//               home in tags auto)
//   space (o)   spacecraft from CelesTrak elements, propagated here with SGP4 (satellite.js): marker, +/-90 s track
//   aprs (x)    APRS stations heard on APRS-IS (only where the collector has an APRS call configured)
//   quakes (e)  earthquakes in the past week: a 12-gon sized by magnitude, bright for M2+ in the last 24 h, labels M2.5+
//   fires (i)   wildfires: perimeters as outlines, a triangle and name at each incident
// Hues follow the HUD: aircraft white (normal tier), spacecraft and APRS blue, hazards magenta.
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import * as sat from '../vendor/satellite/index.js';
import { getJSON } from './api.js';

const COL = { air: 0xa9c4cc, airDim: 0x3d5960, space: 0x5f86ff, spaceDim: 0x2a3f7a, crew: 0xffffff, aprs: 0x5f86ff, hazard: 0xff44ff, hazardDim: 0x7a2a7a };
const GROUPS = ['stations', 'visual', 'starlink'];
const CREWED = { 25544: 'ISS', 48274: 'TIANGONG' };
const KM_NM = 1.852;

const mat = (c) => new THREE.LineBasicMaterial({ color: c });

function lineGeo(pts) {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3)); return g;
}

function label(group, text, cls, x, y, z) {
  const el = document.createElement('div'); el.className = `lbl ${cls}`; el.textContent = text;
  const o = new CSS2DObject(el); o.center.set(0, 0.5); o.position.set(x, y, z); group.add(o); return o;
}

function clear(group) {
  for (const o of [...group.children]) {
    group.remove(o);
    o.traverse?.((c) => { c.geometry?.dispose(); if (c.element) c.element.remove(); });
  }
}

// Short display name for a spacecraft: drop CelesTrak tags like "[DTC]" and long suffixes.
function shortName(norad, name) {
  if (CREWED[norad]) return CREWED[norad];
  return String(name || norad).replace(/\s*\[.*?\]\s*/g, '').replace(/\s*\(.*?\)\s*/g, ' ').trim().slice(0, 14);
}

export class Layers {
  constructor(map, onChange) {
    this.map = map; this.onChange = onChange;
    this.on = { air: false, space: true, aprs: false, quakes: true, fires: true };
    this.tags = 'auto';
    this.groups = {};
    for (const k of ['air', 'space', 'aprs', 'quakes', 'fires']) {
      this.groups[k] = new THREE.Group(); this.groups[k].visible = this.on[k]; map.scene.add(this.groups[k]);
    }
    this.counts = {};
    this.trails = new Map();
    this.sats = []; this.candidates = []; this.tleAt = 0;
    this.aprsEnabled = null;
  }

  // New location: drop everything drawn for the old one.
  reset(loc, tleLoc) {
    this.loc = loc; this.tleLoc = tleLoc; this.trails.clear(); this.candidates = [];
    for (const g of Object.values(this.groups)) clear(g);
    this.counts = {};
    this.refreshSlow();
    const t0 = performance.now();
    this.scanSpace();
    console.info(`polywx space scan ${this.sats.length} sats ${Math.round(performance.now() - t0)} ms`);
  }

  set(key, value) {
    this.on[key] = value;
    this.groups[key].visible = value;
    if (value) {
      if (key === 'air') this.pollAir();
      else if (key === 'space') this.scanSpace();
      else this.refreshSlow();
    } else this.counts[key] = null;
    this.map.render();
  }

  // Radius in NM that covers the map square (to its corners).
  get rangeNM() { return Math.ceil(this.map.area.half * Math.SQRT2 / KM_NM); }

  inside(x, z, m = 0) { return this.map.area.inside(x, z, m); }

  // ---- aircraft, every 2.5 s ----
  async pollAir() {
    if (!this.on.air || !this.loc || this.airBusy) return;
    this.airBusy = true;
    const loc = this.loc;
    try {
      const d = await getJSON(`/api/${loc}/aircraft?dist=${Math.min(this.rangeNM, 250)}`, 15000);
      if (loc === this.loc && this.on.air) this.drawAir(d.ac || []);
    } catch (e) { console.warn('air:', e); } finally { this.airBusy = false; }
  }

  drawAir(list) {
    const P = this.map.proj, g = this.groups.air; clear(g);
    const now = Date.now(), seen = new Set(), shown = [];
    for (const a of list) {
      if (a.lat == null || a.lon == null || a.alt_baro === 'ground') continue;
      const x = P.x(a.lon), z = P.z(a.lat); if (!this.inside(x, z)) continue;
      seen.add(a.hex);
      const tr = this.trails.get(a.hex) || []; tr.push([x, z, now]); while (tr.length > 10) tr.shift();
      this.trails.set(a.hex, tr);
      shown.push({ a, x, z, d: Math.hypot(x, z), tr });
    }
    for (const k of this.trails.keys()) if (!seen.has(k)) this.trails.delete(k);
    const pts = [], trail = [];
    for (const { a, x, z, tr } of shown) {
      const h = ((a.track ?? 0) * Math.PI) / 180, s = 1.6, dx = Math.sin(h), dz = -Math.cos(h), px = -dz, pz = dx;
      const nose = [x + dx * s, z + dz * s], l = [x - dx * s * 0.7 + px * s * 0.7, z - dz * s * 0.7 + pz * s * 0.7], r = [x - dx * s * 0.7 - px * s * 0.7, z - dz * s * 0.7 - pz * s * 0.7];
      pts.push(l[0], 0.5, l[1], nose[0], 0.5, nose[1], nose[0], 0.5, nose[1], r[0], 0.5, r[1]);
      for (let k = 1; k < tr.length; k++) trail.push(tr[k - 1][0], 0.45, tr[k - 1][1], tr[k][0], 0.45, tr[k][1]);
    }
    g.add(new THREE.LineSegments(lineGeo(pts), mat(COL.air)));
    if (trail.length) g.add(new THREE.LineSegments(lineGeo(trail), mat(COL.airDim)));
    // labels: all, none, or (auto) the 12 nearest home
    const lab = this.tags === 'off' ? [] : this.tags === 'all' ? shown : [...shown].sort((p, q) => p.d - q.d).slice(0, 8);
    for (const { a, x, z } of lab) {
      const fl = typeof a.alt_baro === 'number' ? String(Math.round(a.alt_baro / 100)).padStart(3, '0') : '---';
      label(g, `${(a.flight || a.r || a.hex).trim()} ${fl}`, 'air', x, 0.5, z);
    }
    this.counts.air = shown.length;
    this.map.render(); this.onChange?.();
  }

  // ---- slow layers: quakes, fires, APRS (every 60 s) ----
  async refreshSlow() {
    const loc = this.loc; if (!loc) return;
    const jobs = [];
    if (this.on.quakes) jobs.push(getJSON(`/api/${loc}/quakes`).then((d) => loc === this.loc && this.drawQuakes(d.quakes || [])).catch((e) => console.warn('quakes:', e)));
    if (this.on.fires) jobs.push(getJSON(`/api/${loc}/fires`).then((d) => loc === this.loc && this.drawFires(d.fires || [], d.perimeters || [])).catch((e) => console.warn('fires:', e)));
    if (this.on.aprs) jobs.push(getJSON(`/api/${loc}/aprs`).then((d) => loc === this.loc && this.drawAprs(d)).catch((e) => console.warn('aprs:', e)));
    await Promise.all(jobs);
    this.map.render(); this.onChange?.();
  }

  drawQuakes(list) {
    const P = this.map.proj, g = this.groups.quakes; clear(g);
    const now = Date.now() / 1000, bright = [], dim = [];
    let n = 0;
    for (const q of list) {
      const x = P.x(q.lon), z = P.z(q.lat); if (!this.inside(x, z)) continue;
      n++;
      const recent = now - q.t < 86400 && q.mag >= 2, r = 0.8 + Math.pow(Math.max(q.mag, 0.5), 1.6) * 0.9;
      const out = recent ? bright : dim;
      for (let k = 0; k < 12; k++) {
        const a0 = (k / 12) * 2 * Math.PI, a1 = ((k + 1) / 12) * 2 * Math.PI;
        out.push(x + r * Math.cos(a0), 0.35, z + r * Math.sin(a0), x + r * Math.cos(a1), 0.35, z + r * Math.sin(a1));
      }
      if (q.mag >= 2.5) {  // small quakes are rings only, or the area around a fault fills with labels
        const h = Math.round((now - q.t) / 3600);
        label(g, `M${q.mag.toFixed(1)} ${h < 48 ? `${h}H` : `${Math.round(h / 24)}D`}`, recent ? 'hazard' : 'hazard dim', x + r, 0.35, z);
      }
    }
    if (bright.length) g.add(new THREE.LineSegments(lineGeo(bright), mat(COL.hazard)));
    if (dim.length) g.add(new THREE.LineSegments(lineGeo(dim), mat(COL.hazardDim)));
    this.counts.quakes = n;
  }

  drawFires(fires, perims) {
    const P = this.map.proj, g = this.groups.fires; clear(g);
    const segs = [];
    for (const pm of perims) for (const ring of pm.rings || []) {
      let prev = null;
      for (const [lon, lat] of ring) {
        const c = [P.x(lon), P.z(lat)];
        if (prev && this.inside(prev[0], prev[1]) && this.inside(c[0], c[1])) segs.push(prev[0], 0.3, prev[1], c[0], 0.3, c[1]);
        prev = c;
      }
    }
    let n = 0;
    const tri = [];
    for (const f of fires) {
      const x = P.x(f.lon), z = P.z(f.lat); if (!this.inside(x, z)) continue;
      n++;
      const s = 1.4;
      tri.push(x, 0.4, z - s, x + s, 0.4, z + s * 0.8, x + s, 0.4, z + s * 0.8, x - s, 0.4, z + s * 0.8, x - s, 0.4, z + s * 0.8, x, 0.4, z - s);
      const size = f.acres ? `${Math.round(f.acres).toLocaleString('en-US')} AC` : f.ha ? `${Math.round(f.ha)} HA` : '';
      const cont = f.contained != null ? ` ${Math.round(f.contained)}%` : '';
      label(g, `${String(f.name || 'FIRE').slice(0, 16)} ${size}${cont}`.trim(), 'hazard', x + s, 0.4, z);
    }
    if (segs.length) g.add(new THREE.LineSegments(lineGeo(segs), mat(COL.hazard)));
    if (tri.length) g.add(new THREE.LineSegments(lineGeo(tri), mat(COL.hazard)));
    this.counts.fires = n;
  }

  drawAprs(d) {
    const P = this.map.proj, g = this.groups.aprs; clear(g);
    this.aprsEnabled = !!d.enabled;
    if (!d.enabled) { this.counts.aprs = null; return; }
    const pts = [], tracks = [];
    let n = 0;
    for (const s of d.stations || []) {
      const x = P.x(s.lon), z = P.z(s.lat); if (!this.inside(x, z)) continue;
      n++;
      const r = 0.9;
      pts.push(x - r, 0.4, z, x, 0.4, z - r, x, 0.4, z - r, x + r, 0.4, z, x + r, 0.4, z, x, 0.4, z + r, x, 0.4, z + r, x - r, 0.4, z);
      const tr = (s.track || []).map(([la, lo]) => [P.x(lo), P.z(la)]);
      for (let k = 1; k < tr.length; k++) tracks.push(tr[k - 1][0], 0.38, tr[k - 1][1], tr[k][0], 0.38, tr[k][1]);
      if (this.tags !== 'off') label(g, s.wx?.temp_f != null ? `${s.call} ${Math.round(s.wx.temp_f)}` : s.call, 'aprs', x + r, 0.4, z);
    }
    if (pts.length) g.add(new THREE.LineSegments(lineGeo(pts), mat(COL.aprs)));
    if (tracks.length) g.add(new THREE.LineSegments(lineGeo(tracks), mat(COL.spaceDim)));
    this.counts.aprs = n;
  }

  // ---- spacecraft ----
  // Orbital elements come from the first collector only (CelesTrak rate-limits repeat downloads); refetched every
  // 3 h, and every 10 min while any group is still missing (the collector downloads them one at a time at start).
  async loadTLE(force = false) {
    const missing = GROUPS.filter((gname) => !this.sats.some((s) => s.group === gname));
    if (!force && !missing.length && Date.now() - this.tleAt < 3 * 3600e3) return;
    const out = [];
    for (const gname of GROUPS) {
      try {
        const d = await getJSON(`/api/${this.tleLoc}/tle?group=${gname}`, 30000);
        for (const r of d.records || []) {
          try { out.push({ group: gname, norad: r.NORAD_CAT_ID, name: shortName(r.NORAD_CAT_ID, r.OBJECT_NAME), rec: sat.json2satrec(r) }); } catch { /* bad record */ }
        }
      } catch (e) { console.warn('tle', gname, e); }
    }
    // a station's docked modules share its orbit: keep one entry per crewed station, and dedupe groups
    const byId = new Map();
    for (const s of out) if (!byId.has(s.norad)) byId.set(s.norad, s);
    const crewOrbit = [...byId.values()].filter((s) => CREWED[s.norad]);
    this.sats = [...byId.values()].filter((s) => CREWED[s.norad] || !crewOrbit.some((c) => s.group === 'stations' && Math.abs(c.rec.no - s.rec.no) < 1e-4 && Math.abs(c.rec.inclo - s.rec.inclo) < 1e-3));
    this.tleAt = Date.now();
    this.scanSpace();
  }

  geo(rec, date) {
    const pv = sat.propagate(rec, date);
    if (!pv?.position || typeof pv.position === 'boolean') return null;
    const g = sat.eciToGeodetic(pv.position, sat.gstime(date));
    return [sat.degreesLat(g.latitude), sat.degreesLong(g.longitude), g.height];
  }

  // Every 30 s: which spacecraft could be over the map within the next minute (only those are drawn every 2 s).
  scanSpace() {
    if (!this.on.space || !this.map.proj || !this.sats.length) return;
    const P = this.map.proj, now = new Date(), reach = this.map.area.half + 600;
    this.candidates = this.sats.filter((s) => {
      const p = this.geo(s.rec, now); if (!p) return false;
      const x = P.x(p[1]), z = P.z(p[0]);
      return Math.abs(x) < reach && Math.abs(z) < reach;
    });
    this.drawSpace();
  }

  drawSpace() {
    if (!this.on.space || !this.map.proj) return;
    const P = this.map.proj, g = this.groups.space; clear(g);
    const now = Date.now(), bright = [], dim = [], track = [];
    let n = 0;
    for (const s of this.candidates) {
      const p = this.geo(s.rec, new Date(now)); if (!p) continue;
      const x = P.x(p[1]), z = P.z(p[0]); if (!this.inside(x, z)) continue;
      n++;
      const crew = !!CREWED[s.norad], r = crew ? 1.8 : 1.0, out = crew ? bright : s.group === 'starlink' ? dim : bright;
      // a small square marker, rotated 45 degrees
      out.push(x - r, 1, z, x, 1, z - r, x, 1, z - r, x + r, 1, z, x + r, 1, z, x, 1, z + r, x, 1, z + r, x - r, 1, z);
      if (s.group !== 'starlink' || this.tags === 'all') {
        let prev = null;
        for (let dt = -90; dt <= 90; dt += 10) {
          const q = this.geo(s.rec, new Date(now + dt * 1000)); if (!q) continue;
          const c = [P.x(q[1]), P.z(q[0])];
          if (prev) track.push(prev[0], 1, prev[1], c[0], 1, c[1]);
          prev = c;
        }
        if (this.tags !== 'off' || crew) label(g, `${s.name} ${Math.round(p[2])}KM`, crew ? 'crew' : 'space', x + r, 1, z);
      }
    }
    if (bright.length) g.add(new THREE.LineSegments(lineGeo(bright), mat(COL.space)));
    if (dim.length) g.add(new THREE.LineSegments(lineGeo(dim), mat(COL.spaceDim)));
    if (track.length) {
      const l = new THREE.LineSegments(lineGeo(track), new THREE.LineDashedMaterial({ color: COL.spaceDim, dashSize: 2, gapSize: 2 }));
      l.computeLineDistances(); g.add(l);
    }
    this.counts.space = n;
    this.map.render(); this.onChange?.();
  }
}
