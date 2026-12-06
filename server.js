import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import {
  SPECIES_BY_ID, XP_REWARDS, MAX_LEVEL, xpForLevel, levelFromXp, stageForLevel,
  SKIN_TONES, HAIR_COLORS, SHIRT_COLORS,
} from './public/shared/data.js';
import { openStore, importLegacyJson } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* no .env file */ }
const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const DEV_MODE = process.env.DEV_MODE !== '0'; // enables the "simulate commit/PR" buttons
const GITHUB_CLIENT_ID = process.env.GITHUB_CLIENT_ID || '';
const GITHUB_CLIENT_SECRET = process.env.GITHUB_CLIENT_SECRET || '';
const OAUTH_ENABLED = !!(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'gitmon.db');
const SPAWN = { x: 24 * 16, y: 22 * 16 };
const SYNC_COOLDOWN_MS = 60_000;
const AUTO_SYNC_MS = 5 * 60_000;

// ---------------------------------------------------------------- database
const store = openStore(DB_FILE);
importLegacyJson(store, path.join(__dirname, 'data', 'db.json'));

// Players currently in the world are kept in memory; positions are flushed to the DB
// periodically and on disconnect. Everything else (XP, links) is written immediately.
const online = new Map(); // playerId -> player
const getPlayer = (id) => online.get(id) || store.loadPlayer(id);

function publicPlayer(p) {
  return {
    id: p.id,
    name: p.name,
    gender: p.gender,
    skin: p.skin,
    hair: p.hair,
    shirt: p.shirt,
    gitmon: { species: p.gitmon.species, nickname: p.gitmon.nickname, xp: p.gitmon.xp },
    github: p.github ? { username: p.github.username } : null,
    stats: p.stats,
    x: p.x, y: p.y, dir: p.dir || 'down',
  };
}

// ---------------------------------------------------------------- XP / evolution
function awardXp(player, kind, count, source) {
  const before = player.gitmon.xp;
  const lvBefore = levelFromXp(before);
  const stBefore = stageForLevel(lvBefore);
  const after = Math.min(xpForLevel(MAX_LEVEL), before + XP_REWARDS[kind] * count);
  const gained = after - before;
  store.recordXp(player.id, player.gitmon.id, after, { source, kind, count, xp: gained });
  player.gitmon.xp = after;
  if (kind === 'commit') player.stats.commits += count;
  if (kind === 'pr_merged') player.stats.prs += count;
  const lvAfter = levelFromXp(after);
  const stAfter = stageForLevel(lvAfter);
  return { gained, lvBefore, lvAfter, evolved: stAfter > stBefore ? { from: stBefore, to: stAfter } : null };
}

function announceProgress(player, results) {
  const sp = SPECIES_BY_ID[player.gitmon.species];
  const first = results[0], last = results[results.length - 1];
  if (!first) return;
  const lvBefore = first.lvBefore, lvAfter = last.lvAfter;
  const evo = results.filter((r) => r.evolved);
  if (lvAfter > lvBefore) {
    broadcast({ t: 'system', text: `${player.name}'s ${player.gitmon.nickname || sp.forms[stageForLevel(lvBefore)]} reached Lv ${lvAfter}!` });
  }
  for (const r of evo) {
    broadcast({ t: 'system', text: `✨ ${player.name}'s ${sp.forms[r.evolved.from]} evolved into ${sp.forms[r.evolved.to]}!` });
  }
  broadcast({ t: 'update', p: publicPlayer(player), evolved: evo.length > 0 });
}

// ---------------------------------------------------------------- GitHub
const GH_HEADERS = { 'User-Agent': 'gitmon-mmo-prototype', Accept: 'application/vnd.github+json' };

// Calls the GitHub API as the player (their OAuth token = their own 5,000 req/hr limit).
async function gh(url, token) {
  const res = await fetch(url, { headers: { ...GH_HEADERS, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (res.status === 401) throw httpError(401, 'GitHub access was revoked. Please connect again.');
  if (res.status === 404) throw httpError(404, 'GitHub user not found');
  if (res.status === 403 || res.status === 429) throw httpError(429, 'GitHub rate limit hit. Try again later.');
  if (!res.ok) throw httpError(502, `GitHub responded ${res.status}`);
  return res.json();
}

function unlinkGithub(player) {
  store.unlinkGithub(player.id);
  player.github = null;
  broadcast({ t: 'update', p: publicPlayer(player) });
}

// Reads the user's activity feed (last ~90 days, up to 300 events) and awards XP
// for each event not seen before. First sync therefore grants your recent history.
async function syncGithub(player) {
  const { username, token } = player.github;
  let commits = 0, prs = 0;
  for (let page = 1; page <= 3; page++) {
    let events;
    try {
      events = await gh(`https://api.github.com/users/${encodeURIComponent(username)}/events?per_page=100&page=${page}`, token);
    } catch (e) {
      if (e.status === 401) unlinkGithub(player); // revoked from GitHub's settings
      throw e;
    }
    if (!Array.isArray(events) || events.length === 0) break;
    const fresh = store.markEventsSeen(player.id, events.map((ev) => String(ev.id)));
    for (const ev of events) {
      if (!fresh.has(String(ev.id))) continue;
      const pl = ev.payload || {};
      if (ev.type === 'PushEvent') {
        // GitHub trimmed commit lists from PushEvent payloads; fall back gracefully.
        const n = Array.isArray(pl.commits) && pl.commits.length ? pl.commits.length
          : Number(pl.distinct_size ?? pl.size) || 1;
        commits += Math.min(n, 20); // cap per push so giant imports don't dominate
      } else if (ev.type === 'PullRequestEvent' && (pl.action === 'merged' || (pl.action === 'closed' && pl.pull_request?.merged))) {
        prs += 1;
      }
    }
    if (events.length < 100) break;
  }
  player.github.lastSync = Date.now();
  store.setLastSync(player.id, player.github.lastSync);
  const results = [];
  if (commits) results.push(awardXp(player, 'commit', commits, 'github'));
  if (prs) results.push(awardXp(player, 'pr_merged', prs, 'github'));
  if (results.length) announceProgress(player, results);
  return { commits, prs, gained: results.reduce((a, r) => a + r.gained, 0) };
}

// Background auto-sync for online players with a connected account.
setInterval(async () => {
  for (const p of online.values()) {
    if (!p.github || Date.now() - (p.github.lastSync || 0) < AUTO_SYNC_MS) continue;
    try {
      const r = await syncGithub(p);
      if (r.gained) sendToPlayer(p.id, { t: 'toast', text: `GitHub sync: +${r.commits} commits, +${r.prs} merged PRs (+${r.gained} XP)` });
    } catch (e) { console.warn('auto-sync failed', p.github?.username, e.message); }
  }
}, 60_000);

// ---------------------------------------------------------------- HTTP
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

async function readJson(req) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > 1e5) throw httpError(413, 'Too large'); }
  try { return body ? JSON.parse(body) : {}; } catch { throw httpError(400, 'Invalid JSON'); }
}

function auth(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const id = store.playerIdForToken(token);
  const p = id && getPlayer(id);
  if (!p) throw httpError(401, 'Not logged in');
  return p;
}

const clean = (s, max) => String(s ?? '').replace(/[^\w .\-]/g, '').trim().slice(0, max);
const pick = (list, v) => (list.includes(v) ? v : list[0]);

const routes = {
  'GET /api/config': async () => ({ devMode: DEV_MODE, xp: XP_REWARDS, githubOAuth: OAUTH_ENABLED }),

  'POST /api/register': async (req) => {
    const b = await readJson(req);
    const name = clean(b.name, 16);
    if (name.length < 2) throw httpError(400, 'Name must be at least 2 characters');
    if (store.nameTaken(name)) throw httpError(409, 'That name is taken');
    if (!SPECIES_BY_ID[b.species]) throw httpError(400, 'Pick a Gitmon');
    const id = crypto.randomUUID();
    let token;
    try {
      token = store.createPlayer(
        {
          id, name,
          gender: b.gender === 'female' ? 'female' : 'male',
          skin: pick(SKIN_TONES, b.skin),
          hair: pick(HAIR_COLORS, b.hair),
          shirt: pick(SHIRT_COLORS, b.shirt),
          x: SPAWN.x, y: SPAWN.y, dir: 'down',
        },
        { species: b.species, nickname: clean(b.nickname, 16) || null },
      );
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw httpError(409, 'That name is taken');
      throw e;
    }
    return { token, player: publicPlayer(store.loadPlayer(id)) };
  },

  'GET /api/me': async (req) => ({ player: publicPlayer(auth(req)) }),

  // Step 1 of OAuth: hand the client a GitHub authorize URL bound to this player via `state`.
  'POST /api/github/connect': async (req) => {
    const p = auth(req);
    if (!OAUTH_ENABLED) throw httpError(503, 'GitHub sign-in is not configured on this server yet (server owner: see README).');
    const { slot } = await readJson(req);
    const state = crypto.randomBytes(20).toString('hex');
    oauthStates.set(state, { playerId: p.id, slot: clean(slot, 20), expires: Date.now() + 10 * 60_000 });
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', GITHUB_CLIENT_ID);
    url.searchParams.set('redirect_uri', `${BASE_URL}/auth/github/callback`);
    url.searchParams.set('state', state);
    url.searchParams.set('scope', ''); // identity + public activity only; no repo access requested
    url.searchParams.set('allow_signup', 'true');
    return { url: url.toString() };
  },

  'POST /api/github/sync': async (req) => {
    const p = auth(req);
    if (!p.github) throw httpError(400, 'Connect a GitHub account first');
    const wait = SYNC_COOLDOWN_MS - (Date.now() - (p.github.lastSync || 0));
    if (wait > 0) throw httpError(429, `Sync cooldown: try again in ${Math.ceil(wait / 1000)}s`);
    const result = await syncGithub(p);
    return { result, player: publicPlayer(p) };
  },

  'POST /api/github/unlink': async (req) => {
    const p = auth(req);
    if (p.github?.token && OAUTH_ENABLED) {
      // Best effort: revoke the grant so it disappears from the user's GitHub settings too.
      fetch(`https://api.github.com/applications/${GITHUB_CLIENT_ID}/grant`, {
        method: 'DELETE',
        headers: {
          ...GH_HEADERS,
          Authorization: 'Basic ' + Buffer.from(`${GITHUB_CLIENT_ID}:${GITHUB_CLIENT_SECRET}`).toString('base64'),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ access_token: p.github.token }),
      }).catch(() => {});
    }
    if (p.github) unlinkGithub(p);
    return { player: publicPlayer(p) };
  },

  // Testing helper: pretend you pushed a commit or merged a PR.
  'POST /api/dev/simulate': async (req) => {
    if (!DEV_MODE) throw httpError(403, 'Dev mode disabled');
    const p = auth(req);
    const { kind, count } = await readJson(req);
    if (!XP_REWARDS[kind]) throw httpError(400, 'Unknown kind');
    const r = awardXp(p, kind, Math.max(1, Math.min(100, Number(count) || 1)), 'dev');
    announceProgress(p, [r]);
    return { result: r, player: publicPlayer(p) };
  },
};

// ---------------------------------------------------------------- GitHub OAuth callback
const oauthStates = new Map(); // state -> { playerId, slot, expires }
setInterval(() => { for (const [k, v] of oauthStates) if (v.expires < Date.now()) oauthStates.delete(k); }, 60_000);

async function githubCallback(url, res) {
  const state = url.searchParams.get('state');
  const pending = state && oauthStates.get(state);
  oauthStates.delete(state); // single use
  const back = (params) => {
    const q = new URLSearchParams(params);
    if (pending?.slot) q.set('slot', pending.slot);
    res.writeHead(302, { Location: `/?${q}` }).end();
  };
  if (!pending || pending.expires < Date.now()) return back({ github_error: 'Sign-in link expired. Please try again.' });
  if (url.searchParams.get('error')) return back({ github_error: 'GitHub authorization was cancelled.' });
  const player = getPlayer(pending.playerId);
  if (!player) return back({ github_error: 'Player not found.' });
  try {
    // Exchange the one-time code for an access token (server-to-server, uses the secret).
    const tokRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { ...GH_HEADERS, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: GITHUB_CLIENT_ID,
        client_secret: GITHUB_CLIENT_SECRET,
        code: url.searchParams.get('code'),
        redirect_uri: `${BASE_URL}/auth/github/callback`,
      }),
    });
    const tok = await tokRes.json();
    if (!tok.access_token) throw httpError(400, tok.error_description || 'Could not get a GitHub token.');
    // Ask GitHub who this token belongs to: this is the verified identity.
    const me = await gh('https://api.github.com/user', tok.access_token);
    const owner = store.githubOwnedByOther(me.id, player.id);
    if (owner) return back({ github_error: `@${me.login} is already connected to another character (${owner.name}).` });
    store.linkGithub(player.id, { githubId: me.id, username: me.login, token: tok.access_token });
    player.github = { id: me.id, username: me.login, token: tok.access_token, lastSync: 0 };
    const r = await syncGithub(player);
    broadcast({ t: 'update', p: publicPlayer(player) });
    back({ github: 'connected', commits: r.commits, prs: r.prs, xp: r.gained });
  } catch (e) {
    console.error('GitHub OAuth failed:', e.message);
    back({ github_error: e.status ? e.message : 'GitHub sign-in failed.' });
  }
}

// ---------------------------------------------------------------- HTTP server
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/auth/github/callback') return githubCallback(url, res);
  const handler = routes[`${req.method} ${url.pathname}`];
  if (handler) {
    try {
      const data = await handler(req);
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
    } catch (e) {
      if (!e.status) console.error(e);
      res.writeHead(e.status || 500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: e.status ? e.message : 'Server error' }));
    }
    return;
  }
  // static files
  const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR)) return res.writeHead(403).end();
  fs.readFile(file, (err, buf) => {
    if (err) return res.writeHead(404).end('Not found');
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }).end(buf);
  });
});

// ---------------------------------------------------------------- WebSocket (realtime world)
const wss = new WebSocketServer({ server });
const clients = new Map(); // ws -> { playerId, chatAt, moving, dirty }

function send(ws, msg) { if (ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(msg, except) { const s = JSON.stringify(msg); for (const ws of clients.keys()) if (ws !== except && ws.readyState === 1) ws.send(s); }
function sendToPlayer(id, msg) { for (const [ws, c] of clients) if (c.playerId === id) send(ws, msg); }
const savePos = (p) => store.savePosition(p.id, p.x, p.y, p.dir);

wss.on('connection', (ws) => {
  ws.on('message', (raw) => {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const c = clients.get(ws);

    if (msg.t === 'hello') {
      const id = store.playerIdForToken(String(msg.token || ''));
      const p = id && getPlayer(id);
      if (!p) return send(ws, { t: 'error', text: 'Bad token' });
      // Kick an older session of the same player.
      for (const [other, oc] of clients) if (oc.playerId === p.id) { send(other, { t: 'kicked' }); other.close(); clients.delete(other); broadcast({ t: 'leave', id: p.id }); }
      online.set(p.id, p);
      clients.set(ws, { playerId: p.id, chatAt: 0 });
      send(ws, { t: 'welcome', you: p.id, players: [...online.values()].map(publicPlayer) });
      broadcast({ t: 'join', p: publicPlayer(p) }, ws);
      broadcast({ t: 'system', text: `${p.name} entered Commitville.` }, ws);
      return;
    }
    if (!c) return;
    const p = online.get(c.playerId);
    if (!p) return;

    if (msg.t === 'move') {
      const x = Number(msg.x), y = Number(msg.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      p.x = Math.max(0, Math.min(48 * 16, x));
      p.y = Math.max(0, Math.min(36 * 16, y));
      p.dir = ['up', 'down', 'left', 'right'].includes(msg.dir) ? msg.dir : 'down';
      c.moving = !!msg.moving;
      c.dirty = true;
    } else if (msg.t === 'chat') {
      const text = String(msg.text || '').trim().slice(0, 140);
      if (!text || Date.now() - c.chatAt < 700) return;
      c.chatAt = Date.now();
      broadcast({ t: 'chat', id: p.id, name: p.name, text });
    }
  });

  ws.on('close', () => {
    const c = clients.get(ws);
    clients.delete(ws);
    if (!c) return;
    const p = online.get(c.playerId);
    if (p) savePos(p);
    if (![...clients.values()].some((o) => o.playerId === c.playerId)) online.delete(c.playerId);
    broadcast({ t: 'leave', id: c.playerId });
  });
});

// 10 Hz position snapshots.
setInterval(() => {
  const moved = [];
  for (const c of clients.values()) {
    if (!c.dirty) continue;
    c.dirty = false;
    const p = online.get(c.playerId);
    if (p) moved.push({ id: p.id, x: Math.round(p.x), y: Math.round(p.y), dir: p.dir, moving: c.moving });
  }
  if (moved.length) broadcast({ t: 'state', players: moved });
}, 100);

// Flush online players' positions every 15 s and on shutdown.
const flushPositions = () => store.tx(() => { for (const p of online.values()) savePos(p); });
setInterval(flushPositions, 15_000);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { flushPositions(); store.db.close(); process.exit(0); });

server.listen(PORT, () => {
  console.log(`Gitmon MMO running at ${BASE_URL}  (db: ${path.relative(__dirname, DB_FILE)}, dev mode: ${DEV_MODE ? 'on' : 'off'}, GitHub sign-in: ${OAUTH_ENABLED ? 'on' : 'NOT CONFIGURED'})`);
});
