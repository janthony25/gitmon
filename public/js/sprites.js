// Procedural pixel art. Everything is drawn into small pixel buffers, auto-outlined,
// then cached as canvases and scaled up with smoothing disabled.

const OUTLINE = '#1d1626';

export function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const f = (c) => Math.max(0, Math.min(255, Math.round(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt)));
  r = f(r); g = f(g); b = f(b);
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

// Seeded RNG so the town looks the same for everyone.
export function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

export class PB {
  constructor(w, h) { this.w = w; this.h = h; this.d = new Array(w * h).fill(null); }
  px(x, y, c) { x = Math.floor(x); y = Math.floor(y); if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.d[y * this.w + x] = c; }
  get(x, y) { return x >= 0 && y >= 0 && x < this.w && y < this.h ? this.d[y * this.w + x] : null; }
  rect(x, y, w, h, c) { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.px(x + i, y + j, c); }
  ell(cx, cy, rx, ry, c) {
    rx = Math.max(0.6, rx); ry = Math.max(0.6, ry);
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++)
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x + 0.5 - cx) / rx, dy = (y + 0.5 - cy) / ry;
        if (dx * dx + dy * dy <= 1) this.px(x, y, c);
      }
  }
  tri(ax, ay, bx, by, cx, cy, c) {
    const minX = Math.floor(Math.min(ax, bx, cx)), maxX = Math.ceil(Math.max(ax, bx, cx));
    const minY = Math.floor(Math.min(ay, by, cy)), maxY = Math.ceil(Math.max(ay, by, cy));
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area) return;
    for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
      const px = x + 0.5, py = y + 0.5;
      const w0 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
      const w1 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 >= 0 && w1 >= 0 && w2 >= 0) this.px(x, y, c);
    }
  }
  line(x0, y0, x1, y1, c, thick = 1) {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1) * 2;
    for (let i = 0; i <= steps; i++) {
      const x = x0 + ((x1 - x0) * i) / steps, y = y0 + ((y1 - y0) * i) / steps;
      if (thick <= 1) this.px(x, y, c); else this.ell(x, y, thick / 2, thick / 2, c);
    }
  }
  outline(c = OUTLINE) {
    const src = this.d.slice();
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) {
      if (src[y * this.w + x]) continue;
      const n = (xx, yy) => xx >= 0 && yy >= 0 && xx < this.w && yy < this.h && src[yy * this.w + xx];
      if (n(x - 1, y) || n(x + 1, y) || n(x, y - 1) || n(x, y + 1)) this.d[y * this.w + x] = c;
    }
    return this;
  }
  flip() {
    const out = new PB(this.w, this.h);
    for (let y = 0; y < this.h; y++) for (let x = 0; x < this.w; x++) out.d[y * this.w + (this.w - 1 - x)] = this.d[y * this.w + x];
    return out;
  }
  silhouette(c) { const out = new PB(this.w, this.h); out.d = this.d.map((v) => (v ? c : null)); return out; }
  canvas() {
    const cv = document.createElement('canvas');
    cv.width = this.w; cv.height = this.h;
    const x = cv.getContext('2d');
    for (let i = 0; i < this.d.length; i++) if (this.d[i]) { x.fillStyle = this.d[i]; x.fillRect(i % this.w, (i / this.w) | 0, 1, 1); }
    return cv;
  }
}

const cache = new Map();
function cached(key, make) {
  let v = cache.get(key);
  if (!v) { v = make(); cache.set(key, v); }
  return v;
}

function eyes(g, x1, x2, y, size = 2) {
  for (const x of [x1, x2]) {
    if (x == null) continue;
    g.rect(x, y, size, size, '#141018');
    g.px(x, y, '#ffffff');
  }
}

// ============================================================ GITMONS (40x40, feet at y=38)
export const GM_W = 40, GM_H = 40;
const CX = 20, GY = 38;

const GITMON_DRAW = {
  // Molten byte-block -> walking torch-block -> furnace golem.
  bytling(g, s, f) {
    const C = ['#4b3b52', '#433447', '#3a2c3f'][s], CL = shade(C, 0.18), CD = shade(C, -0.35);
    const GLOW = '#ff8a2a', HOT = '#ffd23f', EMB = '#ff4d2e';
    const fl = f ? 1 : 0;
    const flame = (x, y, w, h) => {
      g.ell(x, y - h * 0.45 - fl, w, h * 0.65 + fl, EMB);
      g.tri(x - w * 0.8, y - h * 0.6, x - w * 0.2, y - h * 1.35 - fl, x + w * 0.2, y - h * 0.6, EMB);
      g.tri(x, y - h * 0.6, x + w * 0.5, y - h * 1.15 + fl, x + w * 0.9, y - h * 0.5, EMB);
      g.ell(x, y - h * 0.35 - fl, w * 0.55, h * 0.45, GLOW);
      g.ell(x, y - h * 0.2, w * 0.3, h * 0.25, HOT);
    };
    const cracks = (x, y, w, h) => {
      g.line(x + w * 0.2, y + 1, x + w * 0.35, y + h * 0.4, GLOW);
      g.line(x + w * 0.35, y + h * 0.4, x + w * 0.25, y + h * 0.7, GLOW);
      g.line(x + w * 0.75, y + h * 0.55, x + w * 0.9, y + h * 0.85, GLOW);
    };
    if (s === 0) {
      const y = GY - 13 - fl; // floating cube
      flame(CX, y + 1, 4, 7);
      g.rect(CX - 6, y, 12, 11, C);
      g.rect(CX - 6, y, 12, 2, CL);
      g.rect(CX + 4, y + 2, 2, 9, CD);
      cracks(CX - 6, y + 2, 12, 9);
      eyes(g, CX - 4, CX + 1, y + 4);
      g.rect(CX - 1, y + 8, 2, 1, GLOW);
    } else if (s === 1) {
      const y = GY - 22;
      g.rect(CX - 5, GY - 5, 3, 5, CD); g.rect(CX + 2, GY - 5, 3, 5, CD); // legs
      g.rect(CX - 11, y + 8 + fl, 3, 7, C); g.rect(CX + 8, y + 8 - fl, 3, 7, C); // arms
      g.rect(CX - 11, y + 14 + fl, 3, 2, GLOW); g.rect(CX + 8, y + 14 - fl, 3, 2, GLOW);
      flame(CX, y + 1, 6, 11);
      g.rect(CX - 8, y, 16, 18, C);
      g.rect(CX - 8, y, 16, 2, CL);
      g.rect(CX + 5, y + 2, 3, 16, CD);
      cracks(CX - 8, y + 9, 16, 9);
      g.rect(CX - 6, y + 4, 12, 5, '#1d1626'); // visor
      g.rect(CX - 5, y + 5, 3, 3, HOT); g.rect(CX + 2, y + 5, 3, 3, HOT);
      g.rect(CX - 3, y + 12, 6, 3, GLOW); // chest core
    } else {
      const y = GY - 30;
      g.rect(CX - 10, GY - 6, 6, 6, CD); g.rect(CX + 4, GY - 6, 6, 6, CD);
      // shoulders + arms
      g.rect(CX - 18, y + 8, 7, 7, CL); g.rect(CX + 11, y + 8, 7, 7, CL);
      g.rect(CX - 17, y + 15, 5, 9 + fl, C); g.rect(CX + 12, y + 15, 5, 9 - fl, C);
      g.rect(CX - 18, y + 23 + fl, 7, 4, CD); g.rect(CX + 11, y + 23 - fl, 7, 4, CD);
      flame(CX - 15, y + 8, 3, 7); flame(CX + 15, y + 8, 3, 7);
      // body (stacked blocks)
      g.rect(CX - 11, y + 6, 22, 19, C);
      g.rect(CX - 11, y + 6, 22, 2, CL);
      g.rect(CX + 8, y + 8, 3, 17, CD);
      g.rect(CX - 11, y + 15, 22, 1, CD);
      // furnace mouth with bits
      g.rect(CX - 6, y + 17, 12, 7, '#1d1626');
      g.rect(CX - 5, y + 18, 10, 5, EMB);
      g.rect(CX - 4, y + 19, 1, 3, HOT); g.rect(CX - 1, y + 19, 2, 3, HOT); g.rect(CX + 3, y + 19, 1, 3, HOT);
      // head
      flame(CX, y + 1, 7, 12);
      g.rect(CX - 6, y - 2, 12, 9, C);
      g.rect(CX - 6, y - 2, 12, 2, CL);
      g.rect(CX - 5, y + 2, 10, 3, '#1d1626');
      g.rect(CX - 4, y + 3, 3, 1, HOT); g.rect(CX + 1, y + 3, 3, 1, HOT);
    }
  },

  gitpup(g, s, f) {
    const k = [0.62, 0.82, 1][s];
    const O = ['#9a8cf0', '#8371e0', '#6a56c9'][s], D = shade(O, -0.35), B = '#ecebff';
    const NODE = '#f05133';
    // forked tail (a branch!)
    const bx = CX + 7 * k, by = GY - 8 * k;
    g.line(bx, by, bx + 5 * k, by - 7 * k, D, 2);
    g.line(bx + 2 * k, by - 3 * k, bx + 8 * k, by - 3 * k, D, 2);
    g.ell(bx + 5 * k, by - 7 * k, 1.8, 1.8, NODE);
    g.ell(bx + 8 * k, by - 3 * k, 1.8, 1.8, NODE);
    if (s === 2) { g.line(bx + 5 * k, by - 7 * k, bx + 10 * k, by - 9 * k, D, 2); g.ell(bx + 10 * k, by - 9 * k, 1.8, 1.8, '#3fb950'); }
    // body + legs
    g.ell(CX + 1, GY - 7 * k, 8.5 * k, 5.5 * k, O);
    const leg = f ? 1 : 0;
    for (const lx of [-6, -2, 3, 7]) g.rect(CX + lx * k, GY - 4 * k, Math.max(2, 2 * k), 4 * k - (lx === -2 || lx === 7 ? leg : 0) + 0.5, D);
    g.ell(CX + 1, GY - 5 * k, 5 * k, 2.5 * k, B);
    if (s === 2) g.ell(CX - 4 * k, GY - 11 * k, 6 * k, 5 * k, '#4a3a9e'); // mane
    // head
    const hx = CX - 5 * k, hy = GY - 15 * k;
    // ears
    if (s === 0) { g.ell(hx - 5 * k, hy, 2 * k, 4 * k, D); g.ell(hx + 5 * k, hy, 2 * k, 4 * k, D); }
    else { g.tri(hx - 6 * k, hy - 2 * k, hx - 4 * k, hy - 11 * k, hx - 1 * k, hy - 4 * k, D); g.tri(hx + 1 * k, hy - 4 * k, hx + 4 * k, hy - 11 * k, hx + 6 * k, hy - 2 * k, D); }
    g.ell(hx, hy, 6.5 * k, 5.5 * k, O);
    g.ell(hx - 3 * k, hy + 3 * k, 3.5 * k, 2.4 * k, B);
    g.rect(hx - 5 * k, hy + 1.5 * k, 2, 2, '#141018');
    eyes(g, hx - 4 * k, hx + 1.5 * k, hy - 2 * k);
    if (s >= 1) g.rect(hx - 2 * k, hy + 5 * k, 5 * k, 1.5, NODE); // collar
  },

  nullfin(g, s, f) {
    const O = ['#4d9bff', '#3a7fe0', '#2a5fc0'][s], D = shade(O, -0.35), B = '#cfe8ff', FIN = '#7fd3ff';
    const bob = f ? 1 : 0;
    if (s === 0) {
      const y = GY - 8 - bob;
      g.tri(CX + 7, y, CX + 14, y - 6, CX + 14, y + 5, FIN);
      g.tri(CX - 2, y - 6, CX + 3, y - 11, CX + 5, y - 5, FIN);
      g.ell(CX, y, 9, 6.5, O);
      g.ell(CX - 2, y + 2.5, 6, 3, B);
      g.tri(CX - 1, y + 2, CX + 4, y + 7, CX + 5, y + 2, FIN);
      eyes(g, CX - 6, null, y - 3, 3);
      g.px(CX - 8, y + 1, D);
    } else if (s === 1) {
      const y = GY - 9 - bob;
      const segs = [[CX + 10, y + 4, 4], [CX + 5, y + 1, 5], [CX - 1, y - 1, 6], [CX - 6, y - 5, 5.5]];
      g.tri(CX + 12, y + 3, CX + 18, y - 2, CX + 18, y + 9, FIN);
      for (const [x, yy, r] of segs) g.ell(x, yy, r, r, O);
      for (const [x, yy, r] of segs.slice(0, 3)) g.ell(x, yy + r * 0.45, r * 0.6, r * 0.4, B);
      g.tri(CX - 2, y - 6, CX + 6, y - 7, CX + 2, y - 12, FIN);
      g.ell(CX - 9, y - 9, 6, 5, O);
      g.rect(CX - 9, y - 16, 2, 4, '#ff5a8a'); g.tri(CX - 12, y - 16, CX - 4, y - 16, CX - 8, y - 21, '#ff5a8a');
      g.ell(CX - 13, y - 7, 2, 1.4, B);
      eyes(g, CX - 11, null, y - 11, 3);
    } else {
      const y = GY - bob;
      // tail coil + body
      g.ell(CX + 6, y - 6, 11, 6, O);
      g.tri(CX + 14, y - 8, CX + 20, y - 18, CX + 19, y - 3, FIN);
      g.ell(CX + 5, y - 4, 8, 3, B);
      // neck
      g.ell(CX - 4, y - 16, 5.5, 10, O);
      g.ell(CX - 6, y - 14, 3, 7, B);
      for (let i = 0; i < 4; i++) g.tri(CX - 1, y - 24 + i * 5, CX + 6, y - 21 + i * 5, CX, y - 19 + i * 5, FIN);
      // head
      g.ell(CX - 7, y - 28, 7.5, 5.5, O);
      g.ell(CX - 12, y - 25, 4, 2.2, B);
      // broken pointer crest (segfault!)
      g.rect(CX - 6, y - 36, 2, 5, '#ff5a8a'); g.tri(CX - 10, y - 36, CX - 1, y - 36, CX - 5, y - 40, '#ff5a8a');
      g.rect(CX - 1, y - 34, 2, 3, '#ff5a8a'); g.tri(CX - 2, y - 34, CX + 3, y - 36, CX + 2, y - 32, '#ff5a8a');
      eyes(g, CX - 10, CX - 5, y - 30);
      g.px(CX - 14, y - 26, D);
      g.ell(CX - 2, y - 2, 3, 2, D); g.ell(CX + 10, y - 2, 3, 2, D);
    }
  },

  forklet(g, s, f) {
    const LEAF = ['#5fd068', '#43b84d', '#2e9a3a'][s], LD = shade(LEAF, -0.35), BODY = '#c9e98f', BD = shade(BODY, -0.3);
    const sway = f ? 1 : 0;
    if (s < 2) {
      const k = s === 0 ? 0.7 : 0.9;
      const by = GY - 7 * k;
      // stem + forked leaves
      const top = by - 7 * k - 6 * k;
      g.line(CX, by - 5 * k, CX + sway, top, LD, 2);
      g.ell(CX - 4 * k + sway, top - 1, 4.5 * k, 2.3 * k, LEAF);
      g.ell(CX + 4 * k + sway, top - 1, 4.5 * k, 2.3 * k, LEAF);
      if (s === 1) {
        g.ell(CX - 7 * k + sway, top + 5 * k, 4 * k, 2 * k, LEAF);
        g.ell(CX + 8 * k + sway, top + 4 * k, 4 * k, 2 * k, LEAF);
        g.line(CX - 7 * k, by, CX - 12 * k, by - 2 * k, LD, 2); // vine arms
        g.line(CX + 7 * k, by, CX + 12 * k, by - 3 * k, LD, 2);
        g.ell(CX - 12 * k, by - 3 * k, 2, 1.5, LEAF); g.ell(CX + 12 * k, by - 4 * k, 2, 1.5, LEAF);
      }
      g.ell(CX, by, 8 * k, 7 * k, BODY);
      g.ell(CX + 3 * k, by + 2 * k, 3.5 * k, 3.5 * k, shade(BODY, -0.08));
      g.ell(CX - 4 * k, GY - 1, 2.5 * k, 1.5, BD); g.ell(CX + 4 * k, GY - 1, 2.5 * k, 1.5, BD);
      eyes(g, CX - 4 * k, CX + 2 * k, by - 2 * k);
      g.px(CX - 6 * k, by + 1, '#f29bb0'); g.px(CX + 5 * k, by + 1, '#f29bb0');
    } else {
      // Repotree: walking tree
      const TR = '#8b5a2b', TD = shade(TR, -0.35);
      g.ell(CX - 7, GY - 1, 4, 1.6, TD); g.ell(CX + 7, GY - 1, 4, 1.6, TD);
      g.rect(CX - 6, GY - 16, 12, 15, TR);
      g.rect(CX + 3, GY - 16, 3, 15, TD);
      g.line(CX - 6, GY - 12, CX - 13, GY - 18, TR, 2); g.line(CX + 6, GY - 12, CX + 13, GY - 19, TR, 2);
      g.ell(CX + sway, GY - 26, 15, 9, LD);
      g.ell(CX - 6 + sway, GY - 28, 8, 7, LEAF);
      g.ell(CX + 6 + sway, GY - 29, 8, 7, LEAF);
      g.ell(CX + sway, GY - 33, 8, 5, shade(LEAF, 0.15));
      g.ell(CX - 13, GY - 19, 3, 2.5, LEAF); g.ell(CX + 13, GY - 20, 3, 2.5, LEAF);
      for (const [x, y] of [[-8, -24], [5, -32], [9, -24]]) g.ell(CX + x + sway, GY + y, 1.4, 1.4, '#ff6b8a');
      eyes(g, CX - 4, CX + 2, GY - 12);
      g.rect(CX - 2, GY - 7, 4, 1, TD);
    }
  },

  bugbit(g, s, f) {
    const Y = ['#f2d23a', '#e6c229', '#d9a826'][s], YD = shade(Y, -0.35), BLK = '#2a2230';
    const flap = f ? 1 : 0;
    if (s === 0) {
      const y = GY - 7;
      g.line(CX - 3, y - 6, CX - 6, y - 12, BLK); g.line(CX + 2, y - 6, CX + 5, y - 12, BLK);
      g.ell(CX - 6, y - 12 - flap, 1.4, 1.4, '#ff5a5a'); g.ell(CX + 5, y - 12 - flap, 1.4, 1.4, '#ff5a5a');
      for (const lx of [-5, 0, 5]) g.rect(CX + lx - 1, GY - 3, 1, 3, BLK);
      g.ell(CX, y, 8, 6, Y);
      g.rect(CX - 8, y - 1, 16, 2, BLK);
      g.rect(CX - 7, y + 3, 14, 1, YD);
      eyes(g, CX - 4, CX + 2, y - 4);
    } else if (s === 1) {
      const y = GY - 10;
      for (const lx of [-8, -3, 3, 8]) g.line(CX + lx, y + 4, CX + lx * 1.3, GY - 1, BLK);
      g.line(CX - 4, y - 8, CX - 9, y - 16, BLK); g.line(CX + 3, y - 8, CX + 8, y - 16, BLK);
      g.ell(CX - 9, y - 16 - flap, 1.6, 1.6, '#ff5a5a'); g.ell(CX + 8, y - 16 - flap, 1.6, 1.6, '#ff5a5a');
      g.ell(CX, y, 11, 8, Y);
      g.line(CX, y - 7, CX, y + 8, BLK);
      for (const [x, yy] of [[-5, -2], [5, -3], [-6, 4], [6, 3]]) g.ell(CX + x, y + yy, 1.8, 1.8, BLK);
      g.ell(CX, y - 9, 6, 4, BLK);
      eyes(g, CX - 4, CX + 2, y - 11);
      // little magnifying monocle
      g.ell(CX + 6, y - 10, 2.5, 2.5, '#9ad6ff'); g.px(CX + 8, y - 7, BLK);
    } else {
      const y = GY - 16;
      const WING = '#b388ff', WD = shade(WING, -0.3);
      const wy = flap ? -1 : 1;
      g.ell(CX - 10, y - 4 + wy, 10, 9, WING); g.ell(CX + 10, y - 4 + wy, 10, 9, WING);
      g.ell(CX - 8, y + 9, 7, 5, WD); g.ell(CX + 8, y + 9, 7, 5, WD);
      // stack frames on wings
      for (let i = 0; i < 4; i++) {
        g.rect(CX - 16, y - 9 + i * 3, 8, 2, i % 2 ? '#7c4dff' : '#ffe14a');
        g.rect(CX + 8, y - 9 + i * 3, 8, 2, i % 2 ? '#7c4dff' : '#ffe14a');
      }
      g.ell(CX, y + 4, 4, 12, Y);
      for (let i = 0; i < 4; i++) g.rect(CX - 4, y + 2 + i * 4, 8, 1, YD);
      g.ell(CX, y - 9, 5, 4.5, '#f6f0d8');
      g.line(CX - 2, y - 12, CX - 8, y - 20, BLK); g.line(CX + 2, y - 12, CX + 8, y - 20, BLK);
      g.ell(CX - 8, y - 20, 2.5, 1.5, Y); g.ell(CX + 8, y - 20, 2.5, 1.5, Y);
      eyes(g, CX - 4, CX + 2, y - 11);
    }
  },
};

function gitmonPB(species, stage, frame) {
  const g = new PB(GM_W, GM_H);
  GITMON_DRAW[species](g, stage, frame);
  return g.outline();
}

// dir: 'left' | 'right' (front-ish 3/4 view; sprites are drawn facing left)
export function gitmonSprite(species, stage, frame, dir = 'left', white = false) {
  return cached(`gm:${species}:${stage}:${frame}:${dir}:${white}`, () => {
    let g = gitmonPB(species, stage, frame);
    if (dir === 'right') g = g.flip();
    if (white) g = g.silhouette('#ffffff');
    return g.canvas();
  });
}

// ============================================================ CHARACTERS (16x24, feet at y=23)
export const CH_W = 16, CH_H = 24;

function charPB(look, dir, frame) {
  const g = new PB(CH_W, CH_H);
  const { gender, skin, hair, shirt } = look;
  const female = gender === 'female';
  const SD = shade(skin, -0.18), HD = shade(hair, -0.3), SH = shade(shirt, -0.25);
  const pants = female ? '#3b3f58' : '#34495e', shoe = '#3b2a20';
  const step = frame === 1 ? 1 : frame === 3 ? -1 : 0;
  const side = dir === 'left' || dir === 'right';

  // legs
  if (!side) {
    const lL = step === 1 ? 1 : 0, rL = step === -1 ? 1 : 0;
    g.rect(5, 17, 3, 5 - lL, female ? skin : pants); g.rect(5, 21 - lL, 3, 2, shoe);
    g.rect(8, 17, 3, 5 - rL, female ? skin : pants); g.rect(8, 21 - rL, 3, 2, shoe);
  } else {
    const a = step, b = -step;
    g.rect(6 + a, 17, 3, 5, female ? SD : shade(pants, -0.2)); g.rect(5 + a, 21, 4, 2, shoe);
    g.rect(7 + b, 17, 3, 5, female ? skin : pants); g.rect(6 + b, 21, 4, 2, shoe);
  }
  // torso
  if (female) {
    g.rect(4, 11, 8, 5, shirt);
    g.rect(3, 15, 10, 3, SH); // skirt
    g.rect(4, 15, 8, 1, shade(shirt, -0.4));
  } else {
    g.rect(4, 11, 8, 6, shirt);
    g.rect(4, 16, 8, 1, '#2c2c2c'); // belt
  }
  if (!side) g.rect(11, 11, 1, 5, SH);
  // arms
  if (!side) {
    g.rect(2, 11 + (step === 1 ? 0 : 0), 2, 3, shirt); g.rect(2, 14 - step, 2, 3, skin);
    g.rect(12, 11, 2, 3, SH); g.rect(12, 14 + step, 2, 3, skin);
  } else {
    g.rect(7 - step, 11, 3, 3, SH); g.rect(7 - step * 2, 14, 3, 3, skin);
  }
  // head
  g.ell(8, 6.5, 5, 5.5, skin);
  if (dir === 'down') {
    g.ell(8, 3.8, 5.6, 3.4, hair);
    g.rect(3, 3, 10, 2, hair);
    if (female) {
      g.rect(2, 4, 2, 10, hair); g.rect(12, 4, 2, 10, hair);
      g.rect(3, 5, 2, 1, hair);
      g.px(4, 9, '#f3a3a3'); g.px(11, 9, '#f3a3a3');
    } else {
      g.rect(3, 4, 1, 3, hair); g.rect(12, 4, 1, 3, hair);
      g.rect(9, 5, 3, 1, hair);
    }
    g.rect(5, 7, 1, 2, '#1d1626'); g.rect(10, 7, 1, 2, '#1d1626');
    g.rect(7, 10, 2, 1, SD);
  } else if (dir === 'up') {
    g.ell(8, 6, 5.6, 5.8, hair);
    g.rect(4, 3, 8, 1, HD);
    if (female) { g.rect(3, 7, 10, 7, hair); g.rect(5, 13, 6, 1, HD); }
  } else {
    // facing left (right is mirrored)
    g.ell(9, 4, 5.4, 3.6, hair);
    g.rect(8, 3, 6, 6, hair);
    g.rect(3, 4, 4, 1, hair);
    if (female) { g.rect(10, 6, 4, 9, hair); g.rect(12, 13, 2, 2, HD); }
    g.rect(4, 7, 1, 2, '#1d1626');
    g.px(2, 8, skin);
    g.rect(8, 7, 1, 2, SD); // ear
  }
  return g.outline();
}

export function charSprite(look, dir, frame) {
  return cached(`ch:${look.gender}:${look.skin}:${look.hair}:${look.shirt}:${dir}:${frame}`, () => {
    let g = charPB(look, dir === 'right' ? 'left' : dir, frame);
    if (dir === 'right') g = g.flip();
    return g.canvas();
  });
}

// ============================================================ TILES (16x16)
export const TILE = 16;

function noise(g, r, base, specks, n) {
  g.rect(0, 0, 16, 16, base);
  for (let i = 0; i < n; i++) g.px(r() * 16, r() * 16, specks[(r() * specks.length) | 0]);
}

export function tileCanvas(kind, variant = 0, frame = 0) {
  return cached(`tile:${kind}:${variant}:${frame}`, () => {
    const g = new PB(16, 16);
    const r = rng(variant * 7919 + kind.length * 104729 + 17);
    switch (kind) {
      case 'grass':
        noise(g, r, '#5cab4e', ['#4f9a43', '#69b85a', '#4f9a43'], 18);
        if (variant % 3 === 0) { const x = 3 + r() * 10, y = 4 + r() * 8; g.px(x, y, '#3f8a37'); g.px(x + 1, y - 1, '#3f8a37'); g.px(x + 2, y, '#3f8a37'); }
        break;
      case 'flowers': {
        noise(g, r, '#5cab4e', ['#4f9a43', '#69b85a'], 12);
        const cols = ['#ff6b8a', '#ffe14a', '#ffffff', '#b388ff'];
        for (let i = 0; i < 3; i++) {
          const x = 2 + r() * 11, y = 2 + r() * 11, c = cols[(r() * cols.length) | 0];
          g.px(x, y - 1, c); g.px(x - 1, y, c); g.px(x + 1, y, c); g.px(x, y + 1, c); g.px(x, y, '#ffb84a');
        }
        break;
      }
      case 'path':
        noise(g, r, '#d8bc85', ['#c9a970', '#e3c995', '#bfa06a'], 22);
        break;
      case 'stone':
        g.rect(0, 0, 16, 16, '#cfc8b8');
        g.rect(0, 0, 16, 1, '#b8b0a0'); g.rect(0, 0, 1, 16, '#b8b0a0');
        g.rect(0, 8, 16, 1, '#bdb5a5'); g.rect(8, 0, 1, 8, '#bdb5a5'); g.rect(4, 8, 1, 8, '#bdb5a5'); g.rect(12, 8, 1, 8, '#bdb5a5');
        for (let i = 0; i < 6; i++) g.px(r() * 16, r() * 16, '#dcd6c8');
        break;
      case 'sand':
        noise(g, r, '#ecd9a0', ['#e0c98a', '#f5e6b8'], 14);
        break;
      case 'water': {
        g.rect(0, 0, 16, 16, '#3a8fd8');
        const off = frame ? 4 : 0;
        for (let y = 2; y < 16; y += 5) for (let x = 0; x < 16; x += 8) { g.rect((x + off + y) % 16, y, 3, 1, '#7cc4f5'); }
        for (let i = 0; i < 6; i++) g.px(r() * 16, r() * 16, '#2f7cc0');
        break;
      }
    }
    return g.canvas();
  });
}

// ============================================================ OBJECTS
export function treeSprite(variant) {
  return cached(`tree:${variant}`, () => {
    const g = new PB(28, 36);
    const r = rng(variant * 31 + 5);
    const L = ['#2f8f46', '#3a9a4c', '#2a7f45'][variant % 3], LD = shade(L, -0.3), LL = shade(L, 0.2);
    g.rect(11, 24, 6, 11, '#7a4a26'); g.rect(15, 24, 2, 11, '#5e391d');
    g.ell(14, 16, 12, 11, LD);
    g.ell(13, 14, 11, 10, L);
    g.ell(10, 10, 6, 5, LL);
    for (let i = 0; i < 8; i++) g.px(4 + r() * 20, 6 + r() * 16, LD);
    if (variant % 4 === 0) for (let i = 0; i < 3; i++) g.ell(6 + r() * 16, 8 + r() * 12, 1.2, 1.2, '#e74c3c');
    return g.outline().canvas();
  });
}

export function fountainSprite(frame) {
  return cached(`fountain:${frame}`, () => {
    const g = new PB(64, 52);
    g.ell(32, 38, 30, 12, '#9c9486');
    g.ell(32, 37, 27, 10, '#bfb7a8');
    g.ell(32, 37, 23, 8, '#3a8fd8');
    g.ell(28, 36, 6, 2, '#7cc4f5');
    g.rect(29, 16, 6, 20, '#bfb7a8'); g.rect(33, 16, 2, 20, '#9c9486');
    g.ell(32, 16, 10, 4, '#bfb7a8'); g.ell(32, 15, 8, 2.5, '#3a8fd8');
    const h = frame ? 2 : 0;
    g.line(32, 13, 32, 4 + h, '#9ad6ff', 2);
    g.line(31, 6 + h, 24, 14, '#9ad6ff'); g.line(33, 6 + h, 40, 14, '#9ad6ff');
    g.px(23 - h, 30, '#ffffff'); g.px(41 + h, 32, '#ffffff');
    return g.outline().canvas();
  });
}

export function lampSprite() {
  return cached('lamp', () => {
    const g = new PB(10, 30);
    g.rect(4, 6, 2, 22, '#3d3d4a'); g.rect(2, 27, 6, 2, '#3d3d4a');
    g.rect(2, 1, 6, 6, '#3d3d4a'); g.rect(3, 2, 4, 4, '#ffe88a');
    return g.outline().canvas();
  });
}

export function signSprite() {
  return cached('sign', () => {
    const g = new PB(16, 16);
    g.rect(7, 9, 2, 7, '#6b4423');
    g.rect(1, 2, 14, 8, '#a8743f'); g.rect(1, 9, 14, 1, '#7a4f28');
    g.rect(3, 4, 9, 1, '#5e391d'); g.rect(3, 6, 7, 1, '#5e391d');
    return g.outline().canvas();
  });
}

export function benchSprite() {
  return cached('bench', () => {
    const g = new PB(30, 14);
    g.rect(1, 2, 28, 3, '#a8743f'); g.rect(1, 7, 28, 3, '#a8743f');
    g.rect(3, 10, 2, 4, '#5e391d'); g.rect(25, 10, 2, 4, '#5e391d');
    return g.outline().canvas();
  });
}

// Buildings drawn directly with canvas rects (they're big and mostly flat).
export function buildingSprite(b) {
  return cached(`bld:${b.id}`, () => {
    const W = b.w * 16, H = b.h * 16 + 10;
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const x = cv.getContext('2d');
    const roofH = Math.round(H * 0.5);
    const wall = b.wall || '#efe3c8', wallD = shade(wall, -0.18);
    // walls
    x.fillStyle = wall; x.fillRect(2, roofH - 4, W - 4, H - roofH + 4);
    x.fillStyle = wallD; x.fillRect(2, H - 4, W - 4, 4);
    // roof
    x.fillStyle = shade(b.roof, -0.35); x.fillRect(0, 2, W, roofH);
    x.fillStyle = b.roof; x.fillRect(1, 0, W - 2, roofH - 3);
    x.fillStyle = shade(b.roof, 0.15);
    for (let yy = 4; yy < roofH - 4; yy += 5) x.fillRect(1, yy, W - 2, 1);
    // sign board
    x.fillStyle = '#2b2234'; x.fillRect(W / 2 - 22, roofH - 9, 44, 9);
    x.fillStyle = b.accent || '#ffe14a'; x.fillRect(W / 2 - 21, roofH - 8, 42, 7);
    x.fillStyle = '#2b2234';
    x.font = 'bold 6px monospace'; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillText(b.icon || '', W / 2, roofH - 4.5);
    // windows
    const wy = roofH + 4;
    for (const wx of [8, W - 22]) {
      x.fillStyle = '#4a3a2a'; x.fillRect(wx - 1, wy - 1, 16, 12);
      x.fillStyle = '#9ad6ff'; x.fillRect(wx, wy, 14, 10);
      x.fillStyle = '#d9f1ff'; x.fillRect(wx + 1, wy + 1, 4, 3);
      x.fillStyle = '#4a3a2a'; x.fillRect(wx + 6, wy, 1, 10); x.fillRect(wx, wy + 5, 14, 1);
    }
    // door
    const dx = b.doorX * 16 - b.x * 16;
    x.fillStyle = '#4a2f1b'; x.fillRect(dx + 1, H - 22, 14, 22);
    x.fillStyle = '#7a4f2a'; x.fillRect(dx + 3, H - 20, 10, 20);
    x.fillStyle = '#ffe14a'; x.fillRect(dx + 10, H - 11, 2, 2);
    // outline
    x.strokeStyle = OUTLINE; x.lineWidth = 1; x.strokeRect(0.5, 0.5, W - 1, H - 1);
    return cv;
  });
}
