// Screen capture from inside the page: the map's WebGL canvas, the HUD's SVG and the map's text labels composed
// into one canvas, then the theme's colour mapping applied. This is exactly what's on screen, with no
// compositor access needed (GNOME on Wayland doesn't let a background service grab the screen). Used for MCP
// screenshots and for GIFs of the radar loop.

let fontCSS = null;
async function embeddedFont() {   // the HUD SVG is drawn as an image, which can't load external fonts
  if (fontCSS) return fontCSS;
  const buf = await (await fetch('fonts/ShareTechMono-400.woff2')).arrayBuffer();
  let bin = ''; const b = new Uint8Array(buf);
  for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000));
  fontCSS = `@font-face{font-family:"ShareTechMono";src:url(data:font/woff2;base64,${btoa(bin)}) format("woff2");}`;
  return fontCSS;
}

function loadImage(url) {
  return new Promise((ok, fail) => { const im = new Image(); im.onload = () => ok(im); im.onerror = fail; im.src = url; });
}

// Theme as a 3x3 colour matrix applied per pixel (null = full colour), the same one the page applies with CSS.
export function applyMatrix(ctx, w, h, m) {
  if (!m) return;
  const img = ctx.getImageData(0, 0, w, h), d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    d[i] = m[0] * r + m[1] * g + m[2] * b; d[i + 1] = m[3] * r + m[4] * g + m[5] * b; d[i + 2] = m[6] * r + m[7] * g + m[8] * b;
  }
  ctx.putImageData(img, 0, 0);
}

// Compose the screen at `scale` (1 = the panel's native pixels, e.g. 1920x1080). map.render() runs first so the WebGL canvas
// still holds this frame when it's copied.
export async function compose(map, matrix, scale = 1) {
  // CSS pixels x devicePixelRatio, so a 125%-scaled desktop still gives a full 1920x1080 capture
  const W = window.innerWidth, H = window.innerHeight, dpr = window.devicePixelRatio || 1;
  const cv = document.createElement('canvas'); cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.scale(dpr, dpr);
  const win = document.getElementById('mapwin').getBoundingClientRect();
  map.render();
  ctx.drawImage(map.renderer.domElement, win.left, win.top, win.width, win.height);
  // map labels (CSS2D): plain text at their on-screen boxes, clipped to the map window
  ctx.save(); ctx.beginPath(); ctx.rect(win.left, win.top, win.width, win.height); ctx.clip();
  for (const el of document.querySelectorAll('#labels .lbl')) {
    if (el.style.display === 'none' || !el.textContent) continue;
    const r = el.getBoundingClientRect(); if (!r.width) continue;
    const cs = getComputedStyle(el);
    ctx.font = `${cs.fontSize} ShareTechMono, monospace`;
    ctx.textBaseline = 'middle';
    const x = r.left + parseFloat(cs.paddingLeft || 0), y = r.top + r.height / 2, t = el.textContent.toUpperCase();
    ctx.lineWidth = 4; ctx.strokeStyle = '#000'; ctx.strokeText(t, x, y);
    ctx.fillStyle = cs.color; ctx.fillText(t, x, y);
  }
  ctx.restore();
  // the HUD
  const svg = document.getElementById('hud').cloneNode(true);
  svg.setAttribute('width', cv.width); svg.setAttribute('height', cv.height);
  svg.removeAttribute('style'); svg.removeAttribute('class');
  const style = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  style.textContent = await embeddedFont();
  svg.insertBefore(style, svg.firstChild);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }));
  try { ctx.drawImage(await loadImage(url), 0, 0, W, H); } finally { URL.revokeObjectURL(url); }
  applyMatrix(ctx, cv.width, cv.height, matrix);
  if (scale === 1) return cv;
  const out = document.createElement('canvas'); out.width = Math.round(cv.width * scale); out.height = Math.round(cv.height * scale);
  out.getContext('2d').drawImage(cv, 0, 0, out.width, out.height);
  return out;
}

export const toBlob = (cv, type = 'image/png') => new Promise((ok) => cv.toBlob(ok, type));
