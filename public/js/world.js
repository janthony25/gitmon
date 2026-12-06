// The starting town: Commitville. Tile map + collidable objects, generated deterministically.
import {
  TILE, rng, tileCanvas, treeSprite, fountainSprite, lampSprite, signSprite, benchSprite, buildingSprite,
} from './sprites.js';

export const MAP_W = 48, MAP_H = 36;

export const BUILDINGS = [
  { id: 'commit', name: 'Commit Center', icon: 'git commit', x: 6, y: 5, w: 7, h: 5, doorX: 9, roof: '#d9534f', accent: '#ffe14a',
    text: 'Commit Center: your Gitmon gains XP every time you push. (Healing & storage coming soon.)' },
  { id: 'market', name: 'Merge Market', icon: 'git merge', x: 35, y: 5, w: 7, h: 5, doorX: 38, roof: '#3d7bd9', accent: '#9ad6ff',
    text: 'Merge Market: merged PRs are worth 5x a commit. (Shop coming soon.)' },
  { id: 'library', name: 'Repo Library', icon: 'README', x: 5, y: 22, w: 8, h: 5, doorX: 8, roof: '#8e5cc9', accent: '#e8dcff',
    text: 'Repo Library: the Gitdex and leaderboards will live here. (Coming soon.)' },
  { id: 'home', name: 'Dev Den', icon: '~/home', x: 35, y: 22, w: 6, h: 5, doorX: 37, roof: '#3fa66b', accent: '#c9f5d8',
    text: 'Dev Den: your home. Comfy chair, three monitors, zero meetings. (Coming soon.)' },
];

export const SIGNS = [
  { x: 21, y: 13, text: 'Welcome to COMMITVILLE! Push commits (+10 XP) and merge PRs (+50 XP) to level up your Gitmon. Evolves at Lv 16 and Lv 36.' },
  { x: 26, y: 24, text: 'Tip: link your GitHub in the panel (top-left). Your public activity from the last 90 days counts!' },
  { x: 3, y: 17, text: 'West: Legacy Forest. Here be dragons and jQuery. (Zone coming soon.)' },
  { x: 44, y: 20, text: 'East: Microservice Marsh. 47 tiny ponds, all talking to each other. (Zone coming soon.)' },
];

export function buildWorld() {
  const ground = new Array(MAP_W * MAP_H).fill('grass');
  const solid = new Uint8Array(MAP_W * MAP_H);
  const objects = []; // { sprite, x, y (top-left px), sortY, kind }
  const reserved = new Uint8Array(MAP_W * MAP_H); // no trees here
  const idx = (x, y) => y * MAP_W + x;
  const setG = (x, y, k) => { if (x >= 0 && y >= 0 && x < MAP_W && y < MAP_H) { ground[idx(x, y)] = k; reserved[idx(x, y)] = 1; } };
  const fill = (x0, y0, w, h, k) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) setG(x, y, k); };
  const block = (x0, y0, w, h) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { solid[idx(x, y)] = 1; reserved[idx(x, y)] = 1; } };

  // roads
  fill(2, 17, 44, 2, 'path');
  fill(23, 2, 2, 32, 'path');
  fill(2, 29, 44, 2, 'path');
  // plaza
  fill(18, 13, 12, 10, 'stone');
  // pond
  fill(39, 11, 7, 5, 'sand');
  fill(40, 12, 5, 3, 'water');
  block(40, 12, 5, 3);

  // buildings + door paths
  for (const b of BUILDINGS) {
    block(b.x, b.y, b.w, b.h);
    fill(b.x - 1, b.y - 1, b.w + 2, b.h + 2, ground[idx(b.x - 1, b.y - 1)] === 'path' ? 'path' : 'grass');
    const doorY = b.y + b.h;
    const roadY = b.y < 17 ? 17 : 29;
    for (let y = doorY; y < roadY; y++) setG(b.doorX, y, 'path');
    objects.push({ kind: 'building', b, sprite: buildingSprite(b), x: b.x * TILE, y: (b.y + b.h) * TILE - (b.h * TILE + 10), sortY: (b.y + b.h) * TILE });
  }

  // fountain (4x3 footprint in plaza center)
  block(22, 16, 4, 2);
  objects.push({ kind: 'fountain', anim: true, x: 22 * TILE, y: 18 * TILE - 52, sortY: 18 * TILE });

  // lamps around plaza
  for (const [tx, ty] of [[18, 13], [29, 13], [18, 22], [29, 22]]) {
    block(tx, ty, 1, 1);
    objects.push({ kind: 'lamp', sprite: lampSprite(), x: tx * TILE + 3, y: (ty + 1) * TILE - 30, sortY: (ty + 1) * TILE - 1 });
  }
  // benches
  for (const [tx, ty] of [[19, 20], [27, 20]]) {
    objects.push({ kind: 'bench', sprite: benchSprite(), x: tx * TILE - 6, y: ty * TILE + 2, sortY: ty * TILE + 14 });
  }
  // signs
  for (const s of SIGNS) {
    block(s.x, s.y, 1, 1);
    setG(s.x, s.y, ground[idx(s.x, s.y)]);
    objects.push({ kind: 'sign', sign: s, sprite: signSprite(), x: s.x * TILE, y: s.y * TILE, sortY: (s.y + 1) * TILE - 1 });
  }

  // trees: border ring + seeded clusters
  const r = rng(1337);
  const plantTree = (x, y) => {
    if (x < 0 || y < 0 || x >= MAP_W || y >= MAP_H || reserved[idx(x, y)] || solid[idx(x, y)]) return;
    solid[idx(x, y)] = 1;
    reserved[idx(x, y)] = 1;
    const v = (r() * 12) | 0;
    objects.push({ kind: 'tree', sprite: treeSprite(v), x: x * TILE - 6 + (r() * 2 | 0), y: (y + 1) * TILE - 36, sortY: (y + 1) * TILE - 2 });
  };
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
    const edge = x < 2 || y < 2 || x >= MAP_W - 2 || y >= MAP_H - 2;
    if (edge) { reserved[idx(x, y)] = 0; solid[idx(x, y)] = 0; ground[idx(x, y)] = 'grass'; plantTree(x, y); }
  }
  // keep 1-tile margin around roads and plaza free of trees
  for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
    const k = ground[idx(x, y)];
    if (k === 'path' || k === 'stone' || k === 'sand') for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 2 && yy >= 2 && xx < MAP_W - 2 && yy < MAP_H - 2) reserved[idx(xx, yy)] = 1;
    }
  }
  for (const [cx, cy, n] of [[16, 7, 6], [30, 7, 7], [17, 26, 6], [30, 26, 5], [44, 6, 3], [4, 12, 4], [14, 33, 3], [42, 33, 3]]) {
    for (let i = 0; i < n; i++) plantTree(cx + Math.round((r() - 0.5) * 6), cy + Math.round((r() - 0.5) * 5));
  }
  // flowers on free grass
  for (let y = 2; y < MAP_H - 2; y++) for (let x = 2; x < MAP_W - 2; x++) {
    if (ground[idx(x, y)] === 'grass' && !solid[idx(x, y)] && r() < 0.06) ground[idx(x, y)] = 'flowers';
  }

  // pre-render ground (two frames for water animation)
  const groundFrames = [0, 1].map((frame) => {
    const cv = document.createElement('canvas');
    cv.width = MAP_W * TILE; cv.height = MAP_H * TILE;
    const ctx = cv.getContext('2d');
    for (let y = 0; y < MAP_H; y++) for (let x = 0; x < MAP_W; x++) {
      const k = ground[idx(x, y)];
      ctx.drawImage(tileCanvas(k, (x * 13 + y * 7) % 9, frame), x * TILE, y * TILE);
    }
    return cv;
  });

  const isSolidAt = (px, py) => {
    const tx = Math.floor(px / TILE), ty = Math.floor(py / TILE);
    if (tx < 0 || ty < 0 || tx >= MAP_W || ty >= MAP_H) return true;
    return solid[idx(tx, ty)] === 1;
  };

  return { ground, solid, objects, groundFrames, isSolidAt, fountainSprite };
}
