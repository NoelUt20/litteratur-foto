// Decides from a small grey picture whether a whole page of text is in view,
// whether it is still, and whether it is a page that was already taken.
export const LONG = 480; // long side of the grey picture
const CELL = 15, MIN_CHANGES = 36;

export function toGrey(rgba) {
  const g = new Uint8Array(rgba.length >> 2);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = (rgba[i] * 77 + rgba[i + 1] * 151 + rgba[i + 2] * 28) >> 8;
  return g;
}

// A cell holds text when it is bright paper with a smaller share of dark ink.
export function findPage(g, w, h) {
  const cw = Math.floor(w / CELL), ch = Math.floor(h / CELL), T = new Uint8Array(cw * ch), buf = new Uint8Array(CELL * CELL);
  const his = new Uint8Array(cw * ch), los = new Uint8Array(cw * ch), inks = new Float32Array(cw * ch);
  let along = 0, across = 0, n = 0;
  // How often the cell changes between ink and paper. The edge of a page changes
  // once per row at most; letters change several times.
  const changes = (x0, y0, cut) => {
    let k = 0;
    for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) {
      const i = (y0 + y) * w + x0 + x, v = g[i] < cut;
      if (x + 1 < CELL && g[i + 1] < cut !== v) k++;
      if (y + 1 < CELL && g[i + w] < cut !== v) k++;
    }
    return k;
  };
  // Strength of the stripes over two cells: along rows and along columns.
  const stripes = (x0, y0) => {
    const spread = (a) => { let s = 0, q = 0; for (const v of a) { s += v; q += v * v; } return q - (s * s) / CELL; };
    const r = new Float32Array(CELL), c = new Float32Array(CELL);
    for (let i = 0; i < CELL; i++) for (let j = 0; j < 2 * CELL; j++) { r[i] += g[(y0 + i) * w + x0 + j]; c[i] += g[(y0 + j) * w + x0 + i]; }
    return [spread(r), spread(c)];
  };
  for (let cy = 0; cy < ch; cy++) for (let cx = 0; cx < cw; cx++) {
    for (let y = 0; y < CELL; y++) { const o = (cy * CELL + y) * w + cx * CELL; buf.set(g.subarray(o, o + CELL), y * CELL); }
    buf.sort();
    const i = cy * cw + cx, hi = buf[Math.floor(buf.length * 0.88)], lo = buf[Math.floor(buf.length * 0.04)], cut = (hi + lo) / 2;
    let ink = 0;
    while (ink < buf.length && buf[ink] < cut) ink++;
    his[i] = hi; los[i] = lo; inks[i] = ink / buf.length;
  }
  const paper = his.slice().sort()[Math.floor(his.length * 0.9)];
  for (let i = 0; i < T.length; i++) {
    if (his[i] < 45 || his[i] < paper * 0.45 || (his[i] - los[i]) / his[i] < 0.16 || inks[i] < 0.05 || inks[i] > 0.52) continue;
    if (changes((i % cw) * CELL, Math.floor(i / cw) * CELL, (his[i] + los[i]) / 2) < MIN_CHANGES) continue;
    T[i] = 1; n++;
  }
  for (let y = 0; y < ch - 1; y++) for (let x = 0; x < cw - 1; x++) {
    const i = y * cw + x;
    if (!T[i] || !T[i + 1] || !T[i + cw]) continue;
    const [r, c] = stripes(x * CELL, y * CELL);
    along += r; across += c;
  }
  const none = { page: false, why: "none" };
  // Lines of text make stripes in one direction; most other patterns don't.
  if (n < T.length * 0.1 || Math.max(along, across) < 1.6 * Math.min(along, across)) return none;

  // The widest block of text columns, with the rows it covers.
  const rowsUsed = [];
  for (let y = 0; y < ch; y++) { let k = 0; for (let x = 0; x < cw; x++) k += T[y * cw + x]; if (k >= 3) rowsUsed.push(y); }
  if (rowsUsed.length < 4) return none;
  let best = null, from = -1;
  for (let x = 0; x <= cw; x++) {
    let k = 0;
    if (x < cw) for (const y of rowsUsed) k += T[y * cw + x];
    const on = x < cw && k >= rowsUsed.length * 0.25;
    if (on && from < 0) from = x;
    if (!on && from >= 0) { if (!best || x - from > best.x1 - best.x0) best = { x0: from, x1: x }; from = -1; }
  }
  if (!best || best.x1 - best.x0 < cw * 0.35) return none;
  const width = best.x1 - best.x0;
  const filled = (y) => { let k = 0; for (let x = best.x0; x < best.x1; x++) k += T[y * cw + x]; return k / width; };
  let y0 = 0, y1 = ch;
  while (y0 < ch && filled(y0) < 0.25) y0++;
  while (y1 > y0 && filled(y1 - 1) < 0.25) y1--;
  if (y1 - y0 < 4) return none;
  const box = { x0: best.x0 * CELL, x1: best.x1 * CELL, y0: y0 * CELL, y1: y1 * CELL };
  // Text running out of the picture means words would be missing.
  if (best.x0 === 0 || best.x1 === cw || y0 === 0 || y1 === ch) return { page: false, why: "cut", box };
  return { page: true, box };
}

// Coarse picture for noticing movement; letters are averaged away.
export function coarse(g, w, h) {
  const B = 10, cw = Math.floor(w / B), ch = Math.floor(h / B), out = new Float32Array(cw * ch);
  let sum = 0;
  for (let y = 0; y < ch * B; y++) for (let x = 0; x < cw * B; x++) out[Math.floor(y / B) * cw + Math.floor(x / B)] += g[y * w + x];
  for (const v of out) sum += v;
  const mean = sum / out.length || 1;
  for (let i = 0; i < out.length; i++) out[i] /= mean;
  return out;
}
export function moved(a, b) {
  if (!a || !b || a.length !== b.length) return 1;
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

function half(g, w, h) {
  const W = w >> 1, H = h >> 1, o = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = y * 2 * w + x * 2; o[y * W + x] = g[i] + g[i + 1] + g[i + w] + g[i + w + 1]; }
  return { p: o, w: W, h: H };
}

// Remembers a page as small pieces of its text, also as they would look a bit
// turned, closer or further away.
const PW = 40, PH = 16, REACH = 26;
const VIEWS = [[1, 0], [1, 4], [1, -4], [0.9, 0], [1.1, 0], [0.9, 4], [0.9, -4], [1.1, 4], [1.1, -4]];
const ORDER = [7, 0, 14, 2, 12, 4, 10, 6, 8, 1, 13, 3, 11, 5, 9]; // spread over the page
export function remember(g, w, h, box) {
  const s = half(g, w, h), spots = [];
  const x0 = box.x0 / 2, x1 = box.x1 / 2 - PW, y0 = box.y0 / 2, y1 = box.y1 / 2 - PH;
  for (const o of ORDER) {
    spots.push([Math.round(x0 + (Math.max(0, x1 - x0) * (o % 3)) / 2), Math.round(y0 + (Math.max(0, y1 - y0) * Math.floor(o / 3)) / 4)]);
  }
  const mx = (box.x0 + box.x1) / 4, my = (box.y0 + box.y1) / 4;
  const views = VIEWS.map(([scale, deg]) => {
    const c = Math.cos((deg * Math.PI) / 180), n = Math.sin((deg * Math.PI) / 180), pieces = [];
    for (const [px, py] of spots) {
      // Where the middle of the piece ends up, and the picture around it.
      const ax = px + PW / 2 - mx, ay = py + PH / 2 - my;
      const x = Math.round(mx + scale * (c * ax - n * ay) - PW / 2), y = Math.round(my + scale * (n * ax + c * ay) - PH / 2);
      const v = new Float32Array(PW * PH);
      let m = 0, q = 0, out = false;
      for (let b = 0; b < PH; b++) for (let a = 0; a < PW; a++) {
        const dx = (x + a - mx) / scale, dy = (y + b - my) / scale, u = mx + c * dx + n * dy, t = my - n * dx + c * dy;
        const iu = Math.floor(u), it = Math.floor(t);
        if (iu < 0 || it < 0 || iu + 1 >= s.w || it + 1 >= s.h) { out = true; continue; }
        const fu = u - iu, ft = t - it, i = it * s.w + iu;
        m += v[b * PW + a] = (s.p[i] * (1 - fu) + s.p[i + 1] * fu) * (1 - ft) + (s.p[i + s.w] * (1 - fu) + s.p[i + s.w + 1] * fu) * ft;
      }
      if (out) continue;
      m /= v.length;
      for (let k = 0; k < v.length; k++) { v[k] -= m; q += v[k] * v[k]; }
      q = Math.sqrt(q);
      if (q < m * 0.6) continue; // empty paper says nothing
      for (let k = 0; k < v.length; k++) v[k] /= q;
      pieces.push({ x, y, v });
    }
    return pieces;
  });
  return { views, w: s.w, h: s.h };
}

// The share of the remembered pieces that are found again, all moved the same way.
// Pieces of another page can look alike too, but then each in a different place.
export function likeness(mem, g, w, h) {
  const s = half(g, w, h);
  if (mem.w !== s.w || mem.h !== s.h) return 0;
  const sums = windows(s);
  let top = 0;
  for (const pieces of mem.views) {
    if (pieces.length < 6) continue;
    const at = [];
    let best = 0;
    for (let i = 0; i < pieces.length; i++) {
      if (i === 5 && !at.length) break; // clearly not this view
      // Not enough pieces left to reach the limit.
      if ((best + pieces.length - i) / pieces.length < SAME) break;
      const f = find(pieces[i], s, sums);
      if (!f) continue;
      at.push(f);
      for (const [x, y] of at) best = Math.max(best, at.filter(([a, b]) => Math.abs(a - x) <= AGREE && Math.abs(b - y) <= AGREE).length);
      if (best / pieces.length >= SAME) break;
    }
    top = Math.max(top, best / pieces.length);
    if (top >= SAME) break;
  }
  return top;
}

// The spread of brightness in every window of a piece's size, worked out once.
function windows({ p, w, h }) {
  const W = w + 1, a = new Float64Array(W * (h + 1)), q = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, r = 0, t = 0; x < w; x++) {
    const v = p[y * w + x];
    r += v; t += v * v;
    a[(y + 1) * W + x + 1] = a[y * W + x + 1] + r; q[(y + 1) * W + x + 1] = q[y * W + x + 1] + t;
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y + PH <= h; y++) for (let x = 0; x + PW <= w; x++) {
    const i = y * W + x, j = i + PH * W, m = a[j + PW] - a[j] - a[i + PW] + a[i];
    out[y * w + x] = Math.max(1, q[j + PW] - q[j] - q[i + PW] + q[i] - (m * m) / (PW * PH));
  }
  return out;
}

// Where a piece fits best, as a movement, or null when it fits nowhere.
function find({ x, y, v }, s, sums) {
  let best = MATCH * MATCH, at = null;
  const p = s.p, w = s.w;
  for (let py = Math.max(0, y - REACH); py <= Math.min(s.h - PH, y + REACH); py++) {
    for (let px = Math.max(0, x - REACH); px <= Math.min(w - PW, x + REACH); px++) {
      const all = sums[py * w + px];
      let d = 0;
      // Every other row first: most places are clearly wrong already there.
      for (let b = 0; b < PH; b += 2) for (let a = 0, i = (py + b) * w + px, k = b * PW; a < PW; a++) d += p[i++] * v[k++];
      if (d < 0.15 * Math.sqrt(all)) continue;
      for (let b = 1; b < PH; b += 2) for (let a = 0, i = (py + b) * w + px, k = b * PW; a < PW; a++) d += p[i++] * v[k++];
      const r = d > 0 ? (d * d) / all : 0;
      if (r > best) { best = r; at = [px - x, py - y]; }
    }
  }
  return at;
}
export const MATCH = 0.7, SAME = 0.45, AGREE = 3;

// How crisp the letters are, whatever the light: high for sharp text, low for blur.
export function crispness(g, w, h) {
  let s = 0, q = 0, e = 0, n = 0;
  const steps = new Uint32Array(256);
  for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
    const i = y * w + x, v = g[i], a = g[i + 1] - v, b = g[i + w] - v;
    s += v; q += v * v; e += a * a + b * b; n++; steps[a < 0 ? -a : a]++;
  }
  const spread = q / n - (s / n) ** 2;
  if (spread < 30) return 0;
  // Grain from a dark room also looks like detail. Most of a page is empty
  // paper, so the middle step size there tells how much of it is grain.
  let k = 0, before = 0;
  while (before + steps[k] < n / 2) before += steps[k++];
  const middle = k ? k - 0.5 + (n / 2 - before) / steps[k] : (n / 2 / steps[0]) * 0.5;
  const grain = 4 * (middle / 0.954) ** 2;
  return Math.max(0, e / n - grain) / Math.max(1, spread - grain / 4);
}
