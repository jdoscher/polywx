// Data access and small helpers shared by the scene and the HUD.

export async function getJSON(url, timeoutMs = 30000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, cache: 'no-store' });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error || `${url}: HTTP ${r.status}`);
    return body;
  } finally {
    clearTimeout(t);
  }
}

export const api = {
  locations: () => getJSON('/api/locations'),
  all: (loc) => getJSON(`/api/${loc}/all`),
  geo: (loc) => getJSON(`/api/${loc}/geo`),
  terrain: (loc) => getJSON(`/terrain/${loc}`, 180000),
  // the server picks the map square's bbox, the same one it keeps warm in the collector
  radar: (loc, w, h) => getJSON(`/radar/${loc}?w=${w}&h=${h}`, 90000),
};

// Local wall-clock time in a zone, as a "naive" millisecond count comparable with Date.UTC() of the
// collector's local timestamps ("2026-11-19T14:00", "2026-11-19 04:55").
export function wallNow(tz, d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(d).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
}

export function wallParse(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)/.exec(s || '');
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : NaN;
}

export function hhmm(s) {  // "2026-11-19T16:44-08:00" -> "4:44 PM" (wall time as written)
  const m = /[T ](\d\d):(\d\d)/.exec(s || '');
  if (!m) return '—';
  const h = +m[1];
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;

const WMO = {
  0: 'CLEAR', 1: 'MOSTLY CLEAR', 2: 'PARTLY CLOUDY', 3: 'OVERCAST', 45: 'FOG', 48: 'RIME FOG',
  51: 'LIGHT DRIZZLE', 53: 'DRIZZLE', 55: 'HEAVY DRIZZLE', 56: 'FREEZING DRIZZLE', 57: 'FREEZING DRIZZLE',
  61: 'LIGHT RAIN', 63: 'RAIN', 65: 'HEAVY RAIN', 66: 'FREEZING RAIN', 67: 'FREEZING RAIN',
  71: 'LIGHT SNOW', 73: 'SNOW', 75: 'HEAVY SNOW', 77: 'SNOW GRAINS', 80: 'SHOWERS', 81: 'SHOWERS',
  82: 'HEAVY SHOWERS', 85: 'SNOW SHOWERS', 86: 'SNOW SHOWERS', 95: 'THUNDERSTORMS', 96: 'T-STORMS, HAIL',
  99: 'T-STORMS, HAIL',
};
export const wmoText = (c) => WMO[c] ?? '—';
