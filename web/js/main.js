// polywx entry point: load a location, build the map, HUD and layers, keep them fresh, step the radar loop, and
// follow the shared state (keys here, or scripts/polywxctl.sh from outside).
//
// Keys: l location   h home   w radar   a aircraft   o spacecraft   x APRS   e quakes   i fires   t tags   + - zoom
//       c theme   s shuffle the layout now   g save a GIF of the radar loop (to the gifs folder)
import { api, getJSON } from './api.js';
import { MapScene, levelAtHome } from './scene.js';
import { Hud, LAYOUT, setSwap } from './hud.js';
import { Layers } from './layers.js';
import { THEME_NAMES, applyTheme, themeMatrix } from './theme.js';
import { compose, toBlob } from './capture.js';

const params = new URLSearchParams(location.search);
const RADAR_W = 160, RADAR_H = 160;  // ~1.75 km cells over the 280 km map
const STEP_MS = Math.max(100, +(params.get('step') || 500));   // time per radar frame
const HOLD = 6;                                                   // extra steps the newest frame stays up
const ZOOMS = [1, 0.75, 0.55, 0.4];
const TAGS = ['auto', 'all', 'off'];
const SHUFFLE_MIN = Math.max(0, +(params.get('shuffle') ?? 15));   // burn-in guard period, 0 = off
const STARTED = Date.now() / 1000;
// ?loc= opens a detached preview (screenshots, demos): it never writes the shared state or follows location requests,
// so it can't move the real display.
const DETACHED = params.has('loc');
const errBox = document.getElementById('error');

function showError(msg) { errBox.textContent = msg; errBox.hidden = !msg; if (msg) console.error(msg); }

// place the map window (in 1920x1080 HUD units) before the scene sizes itself
const win = document.getElementById('mapwin');
function placeMap(M) {
  Object.assign(win.style, { left: `${M.x / 19.2}vw`, top: `${M.y / 10.8}vh`, width: `${M.w / 19.2}vw`, height: `${M.h / 10.8}vh` });
}
placeMap(LAYOUT.map);
const hud = new Hud();
const map = new MapScene(document.getElementById('scene'), document.getElementById('labels'));
const layers = new Layers(map, () => drawLayerBar());

let locations = [], loc = null, all = null, radarOk = false, step = 0, building = false;
const st = { radar: true, zoom: 0, tags: 'auto', theme: 'color', gif: 0, shuffle: 0 };   // layer switches: layers.on
let recording = false, shift = [0, 0];
const shotsBusy = new Set();
let stateMtime = 0;

function drawLayerBar() {
  const half = map.area?.half || 140;
  hud.layers({
    radar: st.radar, on: layers.on, counts: layers.counts, aprsEnabled: layers.aprsEnabled, tags: st.tags,
    km: Math.round(2 * half * ZOOMS[st.zoom]), locIndex: locations.indexOf(loc), locCount: locations.length,
  });
}

async function refreshAll() {
  const l = loc;
  try {
    const a = await api.all(l);
    if (l !== loc) return;
    all = a; all.radar_ok = radarOk;
    hud.update(all);
    map.setTownTemps(all.sources?.transect?.data?.points);
  } catch (e) { console.warn('all:', e); }
}

let radarBusy = null;
async function refreshRadar() {
  const l = loc;
  if (radarBusy === l) return;   // one fetch at a time per location (the boot-race retry could double it)
  radarBusy = l;
  try {
    const t0 = performance.now();
    const r = await api.radar(l, RADAR_W, RADAR_H);
    if (l !== loc) return;   // a late answer for the previous location
    const t1 = performance.now();
    hud.motion = map.setRadar(r.frames);
    console.info(`polywx radar ${l} fetch ${Math.round(t1 - t0)} ms build ${Math.round(performance.now() - t1)} ms`);
    map.setRadarVisible(st.radar);
    hud.homeLevel = levelAtHome(r.frames.at(-1)?.rows);
    radarOk = r.frames.length > 0;
    step = 0;
  } catch (e) { radarOk = false; console.warn('radar:', e); } finally { if (radarBusy === l) radarBusy = null; }
}

// Step through the loop oldest -> newest, then hold on the newest for a moment.
function radarTick() {
  const n = map.frames.length;
  if (n < 2 || !st.radar || recording) return;
  step = (step + 1) % (n + HOLD);
  const i = Math.min(step, n - 1);
  hud.radarTime(map.showFrame(i), i, n);
}

let pendingLoc = null;
async function showLocation(name) {
  if (building) { pendingLoc = name; return; }   // a press during a switch: go there once this one is drawn
  if (name === loc) return;
  building = true;
  try {
    loc = name;
    const t0 = performance.now(), mark = (what) => console.info(`polywx ${name} ${what} ${Math.round(performance.now() - t0)} ms`);
    getJSON(`/api/${name}/refresh`).catch(() => {});   // demo cities poll slowly: ask for fresh data now
    const [a, geo, terrain] = await Promise.all([api.all(name), api.geo(name), api.terrain(name)]);
    if (loc !== name) return;
    mark('data');
    all = a;
    const label = name === 'home' ? 'HOME' : (a.labels?.name || name).split(/[ ,]/)[0].toUpperCase();
    map.build({ terrain, geo, home: a.home, label });
    map.setZoom(ZOOMS[st.zoom]);
    mark('map');
    hud.motion = null; hud.homeLevel = 0; radarOk = false;
    all.radar_ok = radarOk;
    hud.update(all);                         // panels switch with the map, before the radar arrives
    map.setTownTemps(all.sources?.transect?.data?.points);
    mark('hud');
    await refreshRadar();
    if (loc !== name) return;
    all.radar_ok = radarOk;
    hud.update(all);
    mark('radar');
    layers.reset(name, locations[0]);
    layers.pollAir();
    drawLayerBar();
    mark('layers');
    showError('');
  } catch (e) {
    showError(`polywx: ${name}: ${e.message || e}`);
  } finally {
    building = false;
    if (pendingLoc) { const next = pendingLoc; pendingLoc = null; showLocation(next); }
  }
}

// ---- state: keys write it, the page polls it so polywxctl.sh changes apply within 2 s ----
async function saveState(patch) {
  try {
    const r = await fetch('/state', { method: 'POST', body: JSON.stringify(patch) });
    stateMtime = (await r.json()).mtime;
  } catch (e) { console.warn('state:', e); }
}

function applyState(s, save = false) {
  for (const k of ['air', 'space', 'aprs', 'quakes', 'fires']) {
    if (typeof s[k] === 'boolean' && s[k] !== layers.on[k]) layers.set(k, s[k]);
  }
  if (typeof s.radar === 'boolean' && s.radar !== st.radar) {
    st.radar = s.radar; map.setRadarVisible(st.radar);
    if (!st.radar) hud.radarTime(null);
  }
  if (Number.isInteger(s.zoom) && s.zoom !== st.zoom && ZOOMS[s.zoom]) { st.zoom = s.zoom; map.setZoom(ZOOMS[st.zoom]); }
  if (TAGS.includes(s.tags) && s.tags !== st.tags) {
    st.tags = s.tags; layers.tags = s.tags;
    layers.pollAir(); layers.drawSpace(); layers.refreshSlow();
  }
  if (THEME_NAMES.includes(s.theme) && s.theme !== st.theme) { st.theme = s.theme; applyTheme(st.theme); }
  // one-shot requests carry a timestamp: act when it changes (start() records the saved ones without acting)
  if (s.gif != null && s.gif !== st.gif) { st.gif = s.gif; recordGif(); }
  if (s.shuffle != null && s.shuffle !== st.shuffle) { st.shuffle = s.shuffle; shuffle(); }
  if (s.location && !DETACHED && locations.includes(s.location) && s.location !== loc) showLocation(s.location);
  drawLayerBar();
  if (save && !DETACHED) saveState(s);
  else if (save && s.location) showLocation(s.location);
}

async function watchState() {
  try {
    const { state, mtime, shots } = await getJSON('/state', 5000);
    if (mtime && mtime !== stateMtime) { stateMtime = mtime; applyState(state); }
    if (!DETACHED) for (const q of shots || []) answerShot(q);
  } catch { /* server restarting */ }
}

const KEYS = { w: 'radar', a: 'air', o: 'space', x: 'aprs', e: 'quakes', i: 'fires' };
window.addEventListener('keydown', (ev) => {
  const k = ev.key.toLowerCase();
  if (KEYS[k]) {
    const key = KEYS[k], now = key === 'radar' ? st.radar : layers.on[key];
    applyState({ [key]: !now }, true);
  } else if (k === 'l') {
    applyState({ location: locations[(locations.indexOf(pendingLoc || loc) + 1) % locations.length] }, true);
  } else if (k === 'h') {
    applyState({ location: locations[0] }, true);
  } else if (k === '+' || k === '=') {
    applyState({ zoom: Math.min(ZOOMS.length - 1, st.zoom + 1) }, true);
  } else if (k === '-' || k === '_') {
    applyState({ zoom: Math.max(0, st.zoom - 1) }, true);
  } else if (k === 't') {
    applyState({ tags: TAGS[(TAGS.indexOf(st.tags) + 1) % TAGS.length] }, true);
  } else if (k === 'c') {
    applyState({ theme: THEME_NAMES[(THEME_NAMES.indexOf(st.theme) + 1) % THEME_NAMES.length] }, true);
  } else if (k === 'g') {
    applyState({ gif: Date.now() }, true);
  } else if (k === 's') {
    applyState({ shuffle: Date.now() }, true);
  }
});

// What's on screen, for scripts and a future MCP get_status.
// Field names follow wxterm's display-status.json, so wxterm's MCP server reads it unchanged.
function reportStatus() {
  if (DETACHED) return;
  fetch('/status', { method: 'POST', body: JSON.stringify({
    time: Date.now() / 1000, started: STARTED, app: 'polywx', location: loc, theme: st.theme,
    layout: LAYOUT.swap ? 'swapped' : 'normal', shift_px: shift, shuffle_min: SHUFFLE_MIN, recording_gif: recording,
    layers: { radar: st.radar, ...layers.on }, counts: layers.counts, air: layers.on.air, space: layers.on.space,
    range_nm: Math.round(map.area ? (map.area.half * ZOOMS[st.zoom]) / 1.852 : 0), zoom: ZOOMS[st.zoom], tags: st.tags,
    radar_frames: map.frames.length, storm_motion: hud.motion, temp_f: all?.sources?.obs?.data?.temp_f ?? null,
  }) }).catch(() => {});
}

function toast(msg, ms = 8000) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, ms);
}

// MCP screenshot request: compose the screen and hand it back.
async function answerShot(q) {
  if (shotsBusy.has(q.id)) return;
  shotsBusy.add(q.id);
  try {
    const cv = await compose(map, themeMatrix(st.theme), q.scale >= 1 ? 1 : 0.5);
    await fetch(`/shot/${q.id}`, { method: 'POST', body: await toBlob(cv) });
  } catch (e) { console.warn('shot:', e); } finally { setTimeout(() => shotsBusy.delete(q.id), 30e3); }
}

// One pass of the radar loop as a GIF: every frame composed off-screen (no screen recorder), the newest held at
// the end, built by the server with ffmpeg into the gifs folder. The burn-in shuffle waits while this runs.
async function recordGif() {
  if (recording || DETACHED || map.frames.length < 2) { if (map.frames.length < 2) toast('NO RADAR LOOP TO RECORD'); return; }
  recording = true;
  const sid = Math.random().toString(36).slice(2, 12), n = map.frames.length, m = themeMatrix(st.theme);
  try {
    for (let i = 0; i < n; i++) {
      hud.radarTime(map.showFrame(i), i, n);
      const cv = await compose(map, m, 1);
      const r = await fetch(`/gif/${sid}/${i}`, { method: 'POST', body: await toBlob(cv) });
      if (!r.ok) throw new Error((await r.json()).error);
    }
    toast('BUILDING GIF...', 60000);
    const r = await fetch(`/gif/${sid}/done`, { method: 'POST', body: JSON.stringify({ location: loc, step: STEP_MS / 1000 }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    toast(`GIF SAVED ${d.file.split('/').pop()} ${(d.bytes / 1e6).toFixed(1)} MB`);
  } catch (e) {
    toast(`GIF FAILED: ${e.message || e}`);
  } finally { recording = false; step = 0; }
}

// Burn-in guard: swap the side columns and shift everything a few pixels, never repeating the current layout.
function shuffle() {
  if (recording) return;
  const opts = [];
  for (const swap of [false, true]) for (const dx of [-3, 0, 3]) for (const dy of [-2, 0, 2]) {
    if (swap !== !!LAYOUT.swap || dx !== shift[0] || dy !== shift[1]) opts.push([swap, dx, dy]);
  }
  const [swap, dx, dy] = opts[Math.floor(Math.random() * opts.length)];
  shift = [dx, dy];
  document.body.style.transform = dx || dy ? `translate(${dx}px, ${dy}px)` : '';
  placeMap(setSwap(swap));
  map.resize();
  if (all) hud.update(all);
  drawLayerBar();
}

async function start() {
  // text is measured for layout, so the font must be in before the first draw
  await document.fonts.load('20px ShareTechMono');
  ({ locations } = await api.locations());
  // saved layers, zoom and tags apply at start; the location never sticks: always the first one (or ?loc=)
  const { state } = await getJSON('/state', 5000).catch(() => ({ state: {} }));
  const first = params.get('loc') && locations.includes(params.get('loc')) ? params.get('loc') : locations[0];
  st.gif = state.gif ?? 0; st.shuffle = state.shuffle ?? 0;
  applyState({ ...state, location: undefined });
  await showLocation(first);
  if (!DETACHED) await saveState({ location: first });
  layers.loadTLE();
  setInterval(() => hud.tick(), 1000);
  setInterval(refreshAll, 60e3);
  setInterval(refreshRadar, 120e3);
  setInterval(() => { if (!map.frames.length) refreshRadar(); }, 10e3);   // collectors' boot race: empty loop at first
  setInterval(radarTick, STEP_MS);
  setInterval(watchState, 2000);
  setInterval(() => layers.pollAir(), 2500);
  setInterval(() => layers.drawSpace(), 2000);
  setInterval(() => layers.scanSpace(), 30e3);
  setInterval(() => layers.loadTLE(), 600e3);
  setInterval(() => layers.refreshSlow(), 60e3);
  setInterval(reportStatus, 10e3);
  if (SHUFFLE_MIN > 0 && !DETACHED) setInterval(shuffle, SHUFFLE_MIN * 60e3);
  window.__polywxReady = true;
  if (params.has('bench')) {   // timing run: visit every location once, then report
    for (const l of locations.slice(1)) { const t = performance.now(); await showLocation(l); console.info(`polywx BENCH ${l} ${Math.round(performance.now() - t)} ms`); }
    console.info('polywx BENCH done');
  }
}

// After suspend every timer and in-flight fetch is stale (fetches made during the wake fail with "failed to fetch"):
// a jump in the wall clock between ticks means the machine slept, so start over with a reload.
// A failed start (server not up yet) also retries instead of leaving the error on screen.
if (!DETACHED) {
  let beat = Date.now();
  setInterval(() => {
    const now = Date.now();
    if (now - beat > 60e3) window.location.reload();
    beat = now;
  }, 5e3);
}

start().catch((e) => {
  showError(`polywx: ${e.message || e}`);
  if (!DETACHED) setTimeout(() => window.location.reload(), 30e3);
});
