import {
  SPECIES, SPECIES_BY_ID, levelFromXp, stageForLevel, levelProgress, XP_REWARDS,
  SKIN_TONES, HAIR_COLORS, SHIRT_COLORS, EVOLVE_LEVELS,
} from '../shared/data.js';
import { charSprite, gitmonSprite, TILE, CH_W, CH_H, GM_W, GM_H } from './sprites.js';
import { buildWorld, MAP_W, MAP_H, BUILDINGS } from './world.js';

const $ = (s) => document.querySelector(s);
const slot = new URLSearchParams(location.search).get('slot') || '';
const TOKEN_KEY = 'gitmon_token' + (slot ? '_' + slot : '');
const store = {
  get() { try { return localStorage.getItem(TOKEN_KEY); } catch { return null; } },
  set(v) { try { localStorage.setItem(TOKEN_KEY, v); } catch {} },
  clear() { try { localStorage.removeItem(TOKEN_KEY); } catch {} },
};

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (store.get() || '') },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

// ===================================================================== CHARACTER CREATION
function startCreation() {
  const sel = { gender: 'male', skin: SKIN_TONES[1], hair: HAIR_COLORS[0], shirt: SHIRT_COLORS[0], species: null };
  $('#create').hidden = false;

  const swatches = (el, list, key) => {
    el.innerHTML = '';
    for (const c of list) {
      const b = document.createElement('button');
      b.className = 'swatch' + (sel[key] === c ? ' on' : '');
      b.style.background = c;
      b.type = 'button';
      b.ariaLabel = c;
      b.onclick = () => { sel[key] = c; el.querySelectorAll('.swatch').forEach((s) => s.classList.remove('on')); b.classList.add('on'); };
      el.appendChild(b);
    }
  };
  swatches($('#skinSw'), SKIN_TONES, 'skin');
  swatches($('#hairSw'), HAIR_COLORS, 'hair');
  swatches($('#shirtSw'), SHIRT_COLORS, 'shirt');
  document.querySelectorAll('[data-gender]').forEach((b) => {
    b.onclick = () => { sel.gender = b.dataset.gender; document.querySelectorAll('[data-gender]').forEach((x) => x.classList.toggle('on', x === b)); };
  });

  // Gitmon cards
  const cards = $('#gmCards');
  cards.innerHTML = '';
  const cardCanvases = [];
  for (const sp of SPECIES) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'gm-card';
    card.style.setProperty('--c', sp.color);
    card.innerHTML = `<canvas width="80" height="80"></canvas>
      <div class="gm-name">${sp.forms[0]}</div>
      <div class="gm-type">${sp.type}</div>
      <div class="gm-blurb">${sp.blurb}</div>
      <div class="gm-evo"></div>`;
    const evo = card.querySelector('.gm-evo');
    sp.forms.forEach((f, i) => {
      const w = document.createElement('div');
      w.className = 'evo-step';
      const cv = document.createElement('canvas'); cv.width = 40; cv.height = 40;
      const x = cv.getContext('2d'); x.imageSmoothingEnabled = false;
      if (i === 0) x.drawImage(gitmonSprite(sp.id, 0, 0, 'left'), 0, 0);
      else { // later forms are silhouettes: evolutions are a surprise
        x.drawImage(gitmonSprite(sp.id, i, 0, 'left', true), 0, 0);
        x.globalCompositeOperation = 'source-in'; x.fillStyle = '#3a3150'; x.fillRect(0, 0, 40, 40);
      }
      w.append(cv, Object.assign(document.createElement('span'), { textContent: i === 0 ? 'Lv 1' : `Lv ${EVOLVE_LEVELS[i]}` }));
      evo.appendChild(w);
      if (i < 2) evo.appendChild(Object.assign(document.createElement('span'), { className: 'arrow', textContent: '›' }));
    });
    card.onclick = () => {
      sel.species = sp.id;
      cards.querySelectorAll('.gm-card').forEach((c) => c.classList.remove('on'));
      card.classList.add('on');
      $('#nickname').placeholder = sp.forms[0];
      $('#createBtn').disabled = false;
    };
    cards.appendChild(card);
    cardCanvases.push([card.querySelector('canvas'), sp.id]);
  }

  // animated previews
  const prev = $('#charPreview').getContext('2d');
  let t = 0, raf;
  const loop = () => {
    t += 1;
    const frame = Math.floor(t / 10) % 4;
    const dirs = ['down', 'left', 'up', 'right'];
    const dir = dirs[Math.floor(t / 120) % 4];
    prev.imageSmoothingEnabled = false;
    prev.clearRect(0, 0, 96, 144);
    prev.fillStyle = 'rgba(0,0,0,.25)'; prev.beginPath(); prev.ellipse(48, 138, 24, 6, 0, 0, 7); prev.fill();
    prev.drawImage(charSprite(sel, dir, frame), 0, 0, CH_W * 6, CH_H * 6);
    for (const [cv, id] of cardCanvases) {
      const x = cv.getContext('2d'); x.imageSmoothingEnabled = false;
      x.clearRect(0, 0, 80, 80);
      const f = Math.floor(t / 20) % 2;
      x.drawImage(gitmonSprite(id, 0, f, 'left'), 0, f ? 1 : 0, 80, 80);
    }
    raf = requestAnimationFrame(loop);
  };
  loop();

  $('#createForm').onsubmit = async (e) => {
    e.preventDefault();
    $('#createErr').textContent = '';
    const btn = $('#createBtn');
    btn.disabled = true;
    try {
      const { token } = await api('/api/register', {
        name: $('#name').value, nickname: $('#nickname').value, ...sel,
      });
      store.set(token);
      cancelAnimationFrame(raf);
      $('#create').hidden = true;
      boot();
    } catch (err) {
      $('#createErr').textContent = err.message;
      btn.disabled = false;
    }
  };
}

// ===================================================================== GAME STATE
const world = { data: null };
const entities = new Map(); // id -> entity
let me = null;
let config = { devMode: false };
let ws = null, kicked = false;
const keys = new Set();
let chatFocused = false;

function makeEntity(p) {
  return {
    id: p.id, p,
    x: p.x, y: p.y, tx: p.x, ty: p.y, dir: p.dir || 'down', moving: false,
    anim: 0, trail: [{ x: p.x, y: p.y }],
    gm: { x: p.x + 14, y: p.y + 4, dir: 'left', anim: 0, stage: stageForLevel(levelFromXp(p.gitmon.xp)) },
    evolveT: 0, prevStage: null, floaters: [], bubble: null,
  };
}

function applyPlayerUpdate(p, evolved) {
  const e = entities.get(p.id);
  if (!e) return;
  const oldXp = e.p.gitmon.xp;
  const oldStage = e.gm.stage;
  const oldLv = levelFromXp(oldXp);
  e.p = { ...p, x: e.p.x, y: e.p.y };
  const newLv = levelFromXp(p.gitmon.xp);
  const gained = p.gitmon.xp - oldXp;
  e.floaters = e.floaters.slice(-2);
  if (gained > 0) e.floaters.push({ text: `+${gained} XP`, t: 0, color: '#7CFFB2' });
  if (newLv > oldLv) e.floaters.push({ text: `LV ${newLv}!`, t: -0.35, color: '#ffe14a' });
  const newStage = stageForLevel(newLv);
  if (evolved || newStage !== oldStage) {
    e.prevStage = oldStage;
    e.evolveT = 3;
    if (e.id === me) showEvolution(p, oldStage, newStage);
  }
  e.gm.stage = newStage;
  if (e.id === me) renderHud();
}

// ===================================================================== NETWORK
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
  ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', token: store.get() }));
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    switch (m.t) {
      case 'welcome': {
        const keep = entities.get(m.you);
        entities.clear();
        me = m.you;
        for (const p of m.players) {
          const e = makeEntity(p);
          if (p.id === me && keep) Object.assign(e, { x: keep.x, y: keep.y, dir: keep.dir, trail: keep.trail, gm: keep.gm });
          entities.set(p.id, e);
        }
        renderHud();
        updateOnline();
        break;
      }
      case 'join': if (m.p.id !== me) entities.set(m.p.id, makeEntity(m.p)); updateOnline(); break;
      case 'leave': if (m.id !== me) entities.delete(m.id); updateOnline(); break;
      case 'state':
        for (const s of m.players) {
          const e = entities.get(s.id);
          if (!e || s.id === me) continue;
          e.tx = s.x; e.ty = s.y; e.dir = s.dir; e.moving = s.moving;
        }
        break;
      case 'update': applyPlayerUpdate(m.p, m.evolved); break;
      case 'chat': {
        logChat(`<b>${esc(m.name)}</b>: ${esc(m.text)}`);
        const e = entities.get(m.id);
        if (e) e.bubble = { text: m.text, t: 5 };
        break;
      }
      case 'system': logChat(`<i>${esc(m.text)}</i>`, 'sys'); break;
      case 'toast': toast(m.text); break;
      case 'kicked': kicked = true; toast('You logged in from another tab.'); break;
      case 'error': if (m.text === 'Bad token') { store.clear(); location.reload(); } break;
    }
  };
  ws.onclose = () => { if (!kicked) setTimeout(connect, 2000); };
}

let lastSent = 0, lastSentKey = '';
function sendMove(e) {
  const now = performance.now();
  const key = `${Math.round(e.x)},${Math.round(e.y)},${e.dir},${e.moving}`;
  if (key === lastSentKey || now - lastSent < 66 || ws?.readyState !== 1) return;
  lastSent = now; lastSentKey = key;
  ws.send(JSON.stringify({ t: 'move', x: e.x, y: e.y, dir: e.dir, moving: e.moving }));
}

// ===================================================================== INPUT
const KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right' };
addEventListener('keydown', (ev) => {
  if (chatFocused || ev.target.closest?.('input, textarea')) return; // let people type in forms
  if (!world.data) return; // still on the creation screen
  if (ev.code === 'Enter') { ev.preventDefault(); $('#chatInput').focus(); return; }
  if (ev.code === 'KeyE' || ev.code === 'Space') { interact(); ev.preventDefault(); return; }
  if (KEYMAP[ev.code]) { keys.add(KEYMAP[ev.code]); ev.preventDefault(); }
});
addEventListener('keyup', (ev) => { if (KEYMAP[ev.code]) keys.delete(KEYMAP[ev.code]); });
addEventListener('blur', () => keys.clear());

// ===================================================================== SIMULATION
const SPEED = 78; // px/s in world units
const FOLLOW = [16, 20, 26];

function collides(x, y) {
  const s = world.data.isSolidAt;
  return s(x - 5, y - 5) || s(x + 5, y - 5) || s(x - 5, y) || s(x + 5, y);
}

function updateTrail(e) {
  const last = e.trail[e.trail.length - 1];
  if (Math.hypot(e.x - last.x, e.y - last.y) >= 1) {
    e.trail.push({ x: e.x, y: e.y });
    if (e.trail.length > 120) e.trail.shift();
  }
}

function updateFollower(e, dt) {
  const g = e.gm;
  const dist = FOLLOW[g.stage] || 18;
  // walk back along the leader's trail until we've covered `dist` px
  let acc = 0, target = e.trail[0];
  for (let i = e.trail.length - 1; i > 0; i--) {
    const a = e.trail[i], b = e.trail[i - 1];
    acc += Math.hypot(a.x - b.x, a.y - b.y);
    if (acc >= dist) { target = b; break; }
  }
  if (e.trail.length < 2) target = { x: e.x + dist * 0.8, y: e.y + 2 };
  const dx = target.x - g.x, dy = target.y - g.y;
  const d = Math.hypot(dx, dy);
  const k = Math.min(1, dt * 10);
  g.x += dx * k; g.y += dy * k;
  if (Math.abs(dx) > 0.3) g.dir = dx < 0 ? 'left' : 'right';
  else if (d < 0.5) g.dir = e.x < g.x ? 'left' : 'right';
  g.anim += dt * (d > 0.5 ? 6 : 2.2);
}

function update(dt) {
  const mine = entities.get(me);
  if (mine) {
    let vx = 0, vy = 0;
    if (keys.has('left')) vx -= 1;
    if (keys.has('right')) vx += 1;
    if (keys.has('up')) vy -= 1;
    if (keys.has('down')) vy += 1;
    mine.moving = !!(vx || vy);
    if (mine.moving) {
      if (vx && vy) { vx *= Math.SQRT1_2; vy *= Math.SQRT1_2; }
      mine.dir = vy < 0 ? 'up' : vy > 0 ? 'down' : vx < 0 ? 'left' : 'right';
      if (vx) mine.dir = vx < 0 ? 'left' : 'right';
      if (vy && !vx) mine.dir = vy < 0 ? 'up' : 'down';
      const nx = mine.x + vx * SPEED * dt, ny = mine.y + vy * SPEED * dt;
      if (!collides(nx, mine.y)) mine.x = nx;
      if (!collides(mine.x, ny)) mine.y = ny;
      mine.anim += dt * 8;
    } else mine.anim = 0;
    mine.tx = mine.x; mine.ty = mine.y;
    sendMove(mine);
    nearbySign(mine);
  }
  for (const e of entities.values()) {
    if (e.id !== me) {
      const k = Math.min(1, dt * 12);
      const dx = e.tx - e.x, dy = e.ty - e.y;
      if (Math.hypot(dx, dy) > 64) { e.x = e.tx; e.y = e.ty; } else { e.x += dx * k; e.y += dy * k; }
      e.anim = e.moving || Math.hypot(dx, dy) > 0.5 ? e.anim + dt * 8 : 0;
    }
    updateTrail(e);
    updateFollower(e, dt);
    if (e.evolveT > 0) e.evolveT -= dt;
    for (const f of e.floaters) f.t += dt;
    e.floaters = e.floaters.filter((f) => f.t < 1.8);
    if (e.bubble && (e.bubble.t -= dt) <= 0) e.bubble = null;
  }
}

// ===================================================================== SIGNS / INTERACTION
let activeSign = null;
function nearbySign(e) {
  let best = null, bd = 26;
  for (const o of world.data.objects) {
    if (o.kind === 'sign') {
      const d = Math.hypot(o.x + 8 - e.x, o.y + 16 - e.y);
      if (d < bd) { bd = d; best = o.sign.text; }
    } else if (o.kind === 'building') {
      const d = Math.hypot(o.b.doorX * TILE + 8 - e.x, (o.b.y + o.b.h) * TILE + 6 - e.y);
      if (d < bd) { bd = d; best = o.b.text; }
    }
  }
  if (best !== activeSign) {
    activeSign = best;
    $('#hint').hidden = !best;
    if (!best) $('#dialog').hidden = true;
  }
}
function interact() {
  if (!activeSign) return;
  const d = $('#dialog');
  if (!d.hidden) { d.hidden = true; return; }
  d.textContent = activeSign;
  d.hidden = false;
}

// ===================================================================== RENDER
const cv = $('#game');
const ctx = cv.getContext('2d');
let scale = 3, camX = 0, camY = 0, time = 0;

function resize() {
  const dpr = window.devicePixelRatio || 1;
  cv.width = Math.floor(innerWidth * dpr);
  cv.height = Math.floor(innerHeight * dpr);
  cv.style.width = innerWidth + 'px';
  cv.style.height = innerHeight + 'px';
  scale = Math.max(2, Math.round(Math.min(cv.width / 440, cv.height / 290)));
}
addEventListener('resize', resize);

function draw() {
  const W = cv.width, H = cv.height;
  const mine = entities.get(me);
  const viewW = W / scale, viewH = H / scale;
  if (mine) {
    camX = Math.max(0, Math.min(MAP_W * TILE - viewW, mine.x - viewW / 2));
    camY = Math.max(0, Math.min(MAP_H * TILE - viewH, mine.y - 12 - viewH / 2));
    if (viewW > MAP_W * TILE) camX = (MAP_W * TILE - viewW) / 2;
    if (viewH > MAP_H * TILE) camY = (MAP_H * TILE - viewH) / 2;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#1f5f35';
  ctx.fillRect(0, 0, W, H);
  const ox = Math.round(-camX * scale), oy = Math.round(-camY * scale);
  ctx.setTransform(scale, 0, 0, scale, ox, oy);
  ctx.imageSmoothingEnabled = false;

  const wf = Math.floor(time * 1.5) % 2;
  ctx.drawImage(world.data.groundFrames[wf], 0, 0);

  // y-sorted drawables
  const list = [];
  const inView = (x, y, w, h) => x + w > camX - 8 && x < camX + viewW + 8 && y + h > camY - 8 && y < camY + viewH + 8;
  for (const o of world.data.objects) {
    const spr = o.kind === 'fountain' ? world.data.fountainSprite(wf) : o.sprite;
    if (inView(o.x, o.y, spr.width, spr.height)) list.push({ y: o.sortY, fn: () => ctx.drawImage(spr, o.x, o.y) });
  }
  for (const e of entities.values()) {
    list.push({ y: e.y, fn: () => drawPlayer(e) });
    list.push({ y: e.gm.y, fn: () => drawGitmon(e) });
  }
  list.sort((a, b) => a.y - b.y);
  for (const d of list) d.fn();

  // screen-space overlay: names, building labels, bubbles, floaters
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const toScreen = (x, y) => [Math.round(x * scale + ox), Math.round(y * scale + oy)];
  const fs = Math.max(11, Math.round(scale * 3.6));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'bottom';
  for (const o of world.data.objects) {
    if (o.kind !== 'building') continue;
    const [sx, sy] = toScreen(o.x + o.b.w * 8, o.y - 2);
    label(o.b.name, sx, sy, `bold ${fs}px "Press Start 2P", monospace`, '#fff', 'rgba(20,14,30,.75)');
  }
  for (const e of entities.values()) {
    const [sx, sy] = toScreen(e.x, e.y - CH_H - 2);
    const lv = levelFromXp(e.p.gitmon.xp);
    label(e.p.name, sx, sy, `bold ${fs}px system-ui, sans-serif`, e.id === me ? '#ffe14a' : '#fff', 'rgba(20,14,30,.6)');
    const sp = SPECIES_BY_ID[e.p.gitmon.species];
    const gmName = e.p.gitmon.nickname || sp.forms[e.gm.stage];
    const [gx, gy] = toScreen(e.gm.x, e.gm.y + 3);
    ctx.textBaseline = 'top';
    label(`${gmName} Lv${lv}`, gx, gy, `${Math.round(fs * 0.8)}px system-ui, sans-serif`, '#d7f5ff', 'rgba(20,14,30,.45)');
    ctx.textBaseline = 'bottom';
    for (const f of e.floaters) {
      if (f.t < 0) continue;
      const [fx, fy] = toScreen(e.gm.x, e.gm.y - 30 - f.t * 18);
      ctx.globalAlpha = Math.max(0, 1 - f.t / 1.8);
      label(f.text, fx, fy, `bold ${fs}px system-ui, sans-serif`, f.color, 'rgba(0,0,0,.5)');
      ctx.globalAlpha = 1;
    }
    if (e.bubble) bubble(e.bubble.text, sx, sy - fs - 6, fs);
  }
}

function label(text, x, y, font, color, bg) {
  ctx.font = font;
  const w = ctx.measureText(text).width;
  const h = parseInt(font.match(/(\d+)px/)[1], 10);
  const top = ctx.textBaseline === 'top' ? y : y - h - 2;
  if (bg) { ctx.fillStyle = bg; roundRect(x - w / 2 - 5, top - 2, w + 10, h + 6, 4); ctx.fill(); }
  ctx.fillStyle = color;
  ctx.fillText(text, x, ctx.textBaseline === 'top' ? y + 1 : y);
}

function bubble(text, x, y, fs) {
  ctx.font = `${fs}px system-ui, sans-serif`;
  const t = text.length > 40 ? text.slice(0, 38) + '…' : text;
  const w = ctx.measureText(t).width + 16, h = fs + 12;
  ctx.fillStyle = '#fff';
  roundRect(x - w / 2, y - h, w, h, 8); ctx.fill();
  ctx.beginPath(); ctx.moveTo(x - 5, y); ctx.lineTo(x + 5, y); ctx.lineTo(x, y + 6); ctx.fill();
  ctx.fillStyle = '#1d1626';
  ctx.textBaseline = 'middle';
  ctx.fillText(t, x, y - h / 2 + 1);
  ctx.textBaseline = 'bottom';
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect ? ctx.roundRect(x, y, w, h, r) : ctx.rect(x, y, w, h);
}

function shadow(x, y, rx) {
  ctx.fillStyle = 'rgba(0,0,0,.22)';
  ctx.beginPath(); ctx.ellipse(x, y, rx, rx * 0.35, 0, 0, Math.PI * 2); ctx.fill();
}

function drawPlayer(e) {
  shadow(e.x, e.y - 0.5, 6);
  const frame = e.anim ? Math.floor(e.anim) % 4 : 0;
  ctx.drawImage(charSprite(e.p, e.dir, frame), Math.round(e.x - CH_W / 2), Math.round(e.y - CH_H + 1));
}

function drawGitmon(e) {
  const g = e.gm;
  const sp = e.p.gitmon.species;
  const f = Math.floor(g.anim) % 2;
  const hop = f ? 1 : 0;
  const stage = g.stage;
  shadow(g.x, g.y - 0.5, [5, 7, 10][stage]);
  const dx = Math.round(g.x - GM_W / 2), dy = Math.round(g.y - GM_H + 2 - hop);
  if (e.evolveT > 0) {
    // flicker between old and new silhouettes, faster as it completes
    const p = 1 - e.evolveT / 3;
    const rate = 4 + p * 26;
    const showNew = Math.floor(time * rate) % 2 === 0;
    const st = p > 0.85 ? stage : showNew ? stage : e.prevStage ?? stage;
    ctx.drawImage(gitmonSprite(sp, st, f, g.dir, p < 0.85), dx, dy);
    ctx.fillStyle = `rgba(255,255,220,${0.25 * Math.sin(p * Math.PI)})`;
    ctx.beginPath(); ctx.arc(g.x, g.y - 14, 26 * p + 6, 0, Math.PI * 2); ctx.fill();
    for (let i = 0; i < 8; i++) {
      const a = time * 3 + (i * Math.PI) / 4, r = 10 + p * 16;
      ctx.fillStyle = i % 2 ? '#ffe14a' : '#ffffff';
      ctx.fillRect(Math.round(g.x + Math.cos(a) * r), Math.round(g.y - 14 + Math.sin(a) * r * 0.7), 2, 2);
    }
    return;
  }
  ctx.drawImage(gitmonSprite(sp, stage, f, g.dir), dx, dy);
}

// ===================================================================== HUD
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderHud() {
  const e = entities.get(me);
  if (!e) return;
  const p = e.p;
  const sp = SPECIES_BY_ID[p.gitmon.species];
  const prog = levelProgress(p.gitmon.xp);
  const stage = stageForLevel(prog.level);
  $('#hudName').textContent = p.name;
  $('#hudGm').textContent = p.gitmon.nickname ? `${p.gitmon.nickname} (${sp.forms[stage]})` : sp.forms[stage];
  $('#hudType').textContent = sp.type;
  $('#hudLv').textContent = `Lv ${prog.level}`;
  $('#hudXpBar').style.width = `${Math.round(prog.pct * 100)}%`;
  $('#hudXp').textContent = prog.needed ? `${prog.into} / ${prog.needed} XP` : 'MAX LEVEL';
  const nextEvo = EVOLVE_LEVELS.find((l) => l > prog.level);
  $('#hudEvo').textContent = nextEvo ? `Evolves at Lv ${nextEvo}` : 'Fully evolved';
  $('#hudStats').textContent = `${p.stats.commits} commits · ${p.stats.prs} merged PRs`;
  const pc = $('#hudPortrait').getContext('2d');
  pc.imageSmoothingEnabled = false;
  pc.clearRect(0, 0, 80, 80);
  pc.drawImage(gitmonSprite(sp.id, stage, 0, 'left'), 0, 0, 80, 80);
  $('#ghOwner').hidden = !!config.githubReady || !!p.github;
  if (p.github) {
    $('#ghLinked').hidden = false; $('#ghForm').hidden = true;
    $('#ghUser').textContent = '@' + p.github.username;
    const auto = p.github.autoXp;
    $('#ghAuto').textContent = auto ? 'auto-XP on' : 'auto-XP off';
    $('#ghAuto').className = 'pill ' + (auto ? 'on' : 'off');
    $('#ghFinish').hidden = auto;
    $('#ghNote').textContent = auto
      ? 'Every commit you push and PR you merge levels your Gitmon instantly, even while you’re offline.'
      : 'One more step: install the Gitmon app on GitHub so your pushes reach the game.';
  } else {
    $('#ghLinked').hidden = true; $('#ghForm').hidden = false;
  }
}

function updateOnline() { $('#online').textContent = `${entities.size} online`; }

function logChat(html, cls = '') {
  const log = $('#chatLog');
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = html;
  log.appendChild(d);
  while (log.children.length > 60) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

function showEvolution(p, from, to) {
  const sp = SPECIES_BY_ID[p.gitmon.species];
  setTimeout(() => {
    const el = $('#evo');
    el.querySelector('.evo-text').innerHTML = `Your <b>${sp.forms[from]}</b> evolved into <b>${sp.forms[to]}</b>!`;
    const c = el.querySelector('canvas').getContext('2d');
    c.imageSmoothingEnabled = false;
    c.clearRect(0, 0, 160, 160);
    c.drawImage(gitmonSprite(sp.id, to, 0, 'left'), 0, 0, 160, 160);
    el.hidden = false;
  }, 3000);
}

function wireHud() {
  const connect = async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try {
      const { url } = await api('/api/github/connect', { slot });
      location.href = url; // off to github.com: sign in, then install the app
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
  $('#ghConnect').onclick = connect;
  $('#ghFinish').onclick = connect;
  $('#ghUnlink').onclick = async () => {
    if (!confirm('Disconnect GitHub from this character? Your Gitmon keeps its XP.')) return;
    try {
      await api('/api/github/unlink', {});
      toast('Disconnected. To fully remove the app, uninstall it at github.com/settings/installations');
    } catch (e) { toast(e.message); }
  };
  document.querySelectorAll('[data-sim]').forEach((b) => {
    b.onclick = async () => {
      try { await api('/api/dev/simulate', { kind: b.dataset.sim, count: Number(b.dataset.n || 1) }); } catch (e) { toast(e.message); }
    };
  });
  $('#evo').onclick = () => ($('#evo').hidden = true);
  $('#resetBtn').onclick = () => {
    if (!confirm('Log out and create a new character? (Your current character stays saved on the server.)')) return;
    store.clear();
    location.reload();
  };
  const input = $('#chatInput');
  input.onfocus = () => { chatFocused = true; keys.clear(); };
  input.onblur = () => { chatFocused = false; };
  input.onkeydown = (ev) => {
    if (ev.key === 'Enter') {
      const text = input.value.trim();
      if (text && ws?.readyState === 1) ws.send(JSON.stringify({ t: 'chat', text }));
      input.value = '';
      input.blur();
    } else if (ev.key === 'Escape') input.blur();
  };
}

// ===================================================================== BOOT
async function boot() {
  try { config = await api('/api/config'); } catch {}
  $('#devbar').hidden = !config.devMode;
  if (!store.get()) return startCreation();
  try {
    await api('/api/me');
  } catch {
    store.clear();
    return startCreation();
  }
  world.data = buildWorld();
  $('#hud').hidden = false;
  $('#chat').hidden = false;
  wireHud();
  resize();
  connect();
  logChat('<i>Welcome to Commitville! WASD/arrows to move · E to read signs · Enter to chat.</i>', 'sys');
  // Result of returning from GitHub sign-in.
  const q = new URLSearchParams(location.search);
  if (q.get('github') === 'connected') {
    const xp = Number(q.get('xp')) || 0;
    toast(xp ? `GitHub connected! Welcome bonus from your recent activity: +${xp} XP. From now on every push counts automatically.` : 'GitHub connected! From now on every push and merged PR levels up your Gitmon automatically.');
  }
  if (q.get('github_error')) toast(q.get('github_error'));
  if (q.has('github') || q.has('github_error')) history.replaceState(null, '', slot ? `/?slot=${encodeURIComponent(slot)}` : '/');
  let last = performance.now();
  const frame = (now) => {
    const dt = Math.max(0, Math.min(0.05, (now - last) / 1000)); // rAF time can precede `last`
    last = now;
    time += dt;
    update(dt);
    draw();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot();
