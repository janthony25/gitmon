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
import {
  GH_HEADERS, loadAppConfig, saveAppConfig, buildManifest, convertManifest, newSmeeChannel,
  verifySignature, startSmeeRelay,
} from './github-app.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* no .env file */ }
const PORT = Number(process.env.PORT || 3000);
const BASE_URL = (process.env.BASE_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const IS_LOCAL_BASE = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE_URL);
const DEV_MODE = process.env.DEV_MODE !== '0'; // enables the "simulate commit/PR" buttons
const SETUP_KEY = process.env.SETUP_KEY || ''; // lets the owner open /setup on a hosted server
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'data', 'gitmon.db');
const APP_FILE = process.env.GITHUB_APP_FILE || path.join(__dirname, 'data', 'github-app.json');
const SPAWN = { x: 24 * 16, y: 22 * 16 };
const MAX_COMMITS_PER_PUSH = 20; // anti-spam: a giant push still only counts this many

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
    github: p.github ? { username: p.github.username, autoXp: !!p.github.installationId } : null,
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
  if (online.has(player.id)) { store.setSeenXp(player.gitmon.id, after); player.gitmon.seenXp = after; }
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

// ---------------------------------------------------------------- GitHub App
let app = loadAppConfig(APP_FILE);
let stopRelay = null;

function startWebhookRelay() {
  stopRelay?.();
  stopRelay = null;
  if (app?.webhook_proxy_url) stopRelay = startSmeeRelay(app.webhook_proxy_url, handleWebhook);
}

async function gh(url, token) {
  const res = await fetch(url, { headers: { ...GH_HEADERS, ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  if (res.status === 401) throw httpError(401, 'GitHub rejected the sign-in. Please try again.');
  if (res.status === 404) throw httpError(404, 'Not found on GitHub');
  if (res.status === 403 || res.status === 429) throw httpError(429, 'GitHub rate limit hit. Try again later.');
  if (!res.ok) throw httpError(502, `GitHub responded ${res.status}`);
  return res.json();
}

function refreshGithub(playerId) {
  const p = online.get(playerId);
  if (!p) return;
  p.github = store.loadPlayer(playerId)?.github ?? null;
  broadcast({ t: 'update', p: publicPlayer(p) });
}

// Webhooks: GitHub calls us the moment a player pushes or a PR is merged. Works for every
// player at once, whether they're online or not.
async function handleWebhook({ event, delivery, signature, rawBody }) {
  if (!app) return { status: 503 };
  if (!verifySignature(app.webhook_secret, rawBody, signature)) {
    console.warn(`[webhooks] rejected ${event} ${delivery}: bad signature`);
    return { status: 401 };
  }
  if (delivery && !store.firstDelivery(delivery)) return { status: 200 }; // redelivery
  const body = JSON.parse(rawBody);

  if (event === 'push') {
    if (body.deleted || !Array.isArray(body.commits)) return { status: 200 };
    const sender = body.sender;
    const pid = store.playerIdForGithub(sender?.id);
    if (!pid) return { status: 200 }; // pusher isn't a player
    const shas = body.commits.filter((c) => c.distinct !== false).map((c) => 'c:' + c.id);
    const fresh = store.markAwarded(sender.id, shas);
    const n = Math.min(fresh.size, MAX_COMMITS_PER_PUSH);
    console.log(`[webhooks] push by @${sender.login} to ${body.repository?.full_name}: ${body.commits.length} commit(s), ${n} new`);
    if (!n) return { status: 200 };
    const player = getPlayer(pid);
    const r = awardXp(player, 'commit', n, 'github');
    announceProgress(player, [r]);
    sendToPlayer(pid, { t: 'toast', text: `⚡ Pushed ${n} commit${n > 1 ? 's' : ''} to ${body.repository?.name} → +${r.gained} XP` });
    broadcast({ t: 'system', text: `${player.name} pushed ${n} commit${n > 1 ? 's' : ''} (+${r.gained} XP)` });
  } else if (event === 'pull_request') {
    const pr = body.pull_request;
    if (body.action !== 'closed' || !pr?.merged) return { status: 200 };
    const author = pr.user; // the PR's author earns the XP when it's merged
    const pid = store.playerIdForGithub(author?.id);
    if (!pid) return { status: 200 };
    if (!store.markAwarded(author.id, ['pr:' + pr.id]).size) return { status: 200 };
    console.log(`[webhooks] PR #${pr.number} by @${author.login} merged in ${body.repository?.full_name}`);
    const player = getPlayer(pid);
    const r = awardXp(player, 'pr_merged', 1, 'github');
    announceProgress(player, [r]);
    sendToPlayer(pid, { t: 'toast', text: `🔀 PR #${pr.number} merged in ${body.repository?.name} → +${r.gained} XP` });
    broadcast({ t: 'system', text: `${player.name} merged a PR (+${r.gained} XP)` });
  } else if (event === 'installation') {
    const inst = body.installation;
    if (body.action === 'deleted') {
      const pid = store.playerIdForGithub(inst.account?.id);
      store.clearInstallation(inst.id);
      if (pid) refreshGithub(pid);
    } else if (body.action === 'created' && inst.account?.type === 'User') {
      store.setInstallation(inst.account.id, inst.id);
      const pid = store.playerIdForGithub(inst.account.id);
      if (pid) refreshGithub(pid);
    }
    console.log(`[webhooks] installation ${body.action} for @${inst.account?.login}`);
  } else if (event === 'ping') {
    console.log('[webhooks] ping received: GitHub can reach this server');
  }
  return { status: 200 };
}

// One-time welcome bonus: the player's public activity from the last ~90 days (GitHub's limit).
// Only events from before they connected; everything after arrives by webhook.
async function backfillHistory(player, token, cutoff) {
  const keysToKind = new Map();
  for (let page = 1; page <= 3; page++) {
    const events = await gh(`https://api.github.com/users/${encodeURIComponent(player.github.username)}/events?per_page=100&page=${page}`, token);
    if (!Array.isArray(events) || !events.length) break;
    for (const ev of events) {
      if (Date.parse(ev.created_at) >= cutoff) continue;
      const pl = ev.payload || {};
      if (ev.type === 'PushEvent') {
        const n = Array.isArray(pl.commits) && pl.commits.length ? pl.commits.length : Number(pl.distinct_size ?? pl.size) || 1;
        keysToKind.set('ev:' + ev.id, ['commit', Math.min(n, MAX_COMMITS_PER_PUSH)]);
      } else if (ev.type === 'PullRequestEvent' && (pl.action === 'merged' || (pl.action === 'closed' && pl.pull_request?.merged))) {
        keysToKind.set('ev:' + ev.id, ['pr_merged', 1]);
      }
    }
    if (events.length < 100) break;
  }
  const fresh = store.markAwarded(player.github.id, [...keysToKind.keys()]);
  let commits = 0, prs = 0;
  for (const k of fresh) { const [kind, n] = keysToKind.get(k); if (kind === 'commit') commits += n; else prs += n; }
  const results = [];
  if (commits) results.push(awardXp(player, 'commit', commits, 'github'));
  if (prs) results.push(awardXp(player, 'pr_merged', prs, 'github'));
  if (results.length) announceProgress(player, results);
  return { commits, prs, xp: results.reduce((a, r) => a + r.gained, 0) };
}

// ---------------------------------------------------------------- HTTP helpers
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }

async function readBody(req, limit = 1e5) {
  let body = '';
  for await (const chunk of req) { body += chunk; if (body.length > limit) throw httpError(413, 'Too large'); }
  return body;
}
async function readJson(req) {
  const body = await readBody(req);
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
const isLocalRequest = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// One-time states for OAuth and app setup redirects.
const states = new Map(); // state -> { kind, playerId?, slot?, expires }
function newState(data) {
  const s = crypto.randomBytes(20).toString('hex');
  states.set(s, { ...data, expires: Date.now() + 15 * 60_000 });
  return s;
}
function takeState(s, kind) {
  const v = s && states.get(s);
  if (s) states.delete(s);
  return v && v.kind === kind && v.expires > Date.now() ? v : null;
}
setInterval(() => { for (const [k, v] of states) if (v.expires < Date.now()) states.delete(k); }, 60_000);

// ---------------------------------------------------------------- JSON API
const routes = {
  'GET /api/config': async () => ({ devMode: DEV_MODE, xp: XP_REWARDS, githubReady: !!app }),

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

  // Starts "Connect GitHub": sign in with the GitHub App (proves identity), then install it.
  'POST /api/github/connect': async (req) => {
    const p = auth(req);
    if (!app) throw httpError(503, 'GitHub isn\'t set up on this server yet. Server owner: open /setup');
    const { slot } = await readJson(req);
    const url = new URL('https://github.com/login/oauth/authorize');
    url.searchParams.set('client_id', app.client_id);
    url.searchParams.set('redirect_uri', `${BASE_URL}/auth/github/callback`);
    url.searchParams.set('state', newState({ kind: 'connect', playerId: p.id, slot: clean(slot, 20) }));
    return { url: url.toString() };
  },

  'POST /api/github/unlink': async (req) => {
    const p = auth(req);
    if (p.github) {
      store.unlinkGithub(p.id);
      p.github = null;
      broadcast({ t: 'update', p: publicPlayer(p) });
    }
    return { player: publicPlayer(p), manageUrl: 'https://github.com/settings/installations' };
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

// ---------------------------------------------------------------- player OAuth callback
async function githubCallback(url, res) {
  const pending = takeState(url.searchParams.get('state'), 'connect');
  const back = (params) => {
    const q = new URLSearchParams(params);
    if (pending?.slot) q.set('slot', pending.slot);
    res.writeHead(302, { Location: `/?${q}` }).end();
  };
  if (!app) return back({ github_error: 'GitHub isn\'t set up on this server yet.' });
  if (url.searchParams.get('error')) return back({ github_error: 'GitHub authorization was cancelled.' });
  const code = url.searchParams.get('code');
  if (!code) return back({ github_error: 'GitHub didn\'t return a sign-in code. Please try again.' });
  try {
    // 1. Exchange the one-time code for a short-lived user token (server-to-server).
    const tokRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { ...GH_HEADERS, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: app.client_id, client_secret: app.client_secret, code, redirect_uri: `${BASE_URL}/auth/github/callback` }),
    });
    const tok = await tokRes.json();
    if (!tok.access_token) throw httpError(400, tok.error_description || 'Could not verify your GitHub account.');
    const token = tok.access_token; // used only during this request, never stored

    // 2. Who is this? (verified identity)
    const me = await gh('https://api.github.com/user', token);

    // 3. Which character? From the state we issued, or (returning from the install page) the existing link.
    const pid = pending?.playerId ?? store.playerIdForGithub(me.id);
    const player = pid && getPlayer(pid);
    if (!player) return back({ github_error: 'Open the game and click "Connect GitHub" to start.' });
    const owner = store.playerIdForGithub(me.id);
    if (owner && owner !== player.id) return back({ github_error: `@${me.login} is already connected to another character.` });

    // 4. Has this account installed the app? Ask GitHub rather than trusting URL params.
    const inst = await gh('https://api.github.com/user/installations?per_page=100', token);
    const installation = (inst.installations || []).find((i) => i.account?.id === me.id);

    const cutoff = Date.now();
    store.linkGithub(player.id, { githubId: me.id, username: me.login });
    store.setInstallation(me.id, installation?.id ?? null);
    player.github = store.loadPlayer(player.id).github;
    const bonus = await backfillHistory(player, token, cutoff).catch(() => ({ commits: 0, prs: 0, xp: 0 }));
    broadcast({ t: 'update', p: publicPlayer(player) });

    // 5. Not installed yet: send them to install it (that page lets them pick repos, private ones too).
    if (!installation) {
      const s = newState({ kind: 'connect', playerId: player.id, slot: pending?.slot });
      return res.writeHead(302, { Location: `https://github.com/apps/${app.slug}/installations/new?state=${s}` }).end();
    }
    back({ github: 'connected', commits: bonus.commits, prs: bonus.prs, xp: bonus.xp });
  } catch (e) {
    console.error('GitHub connect failed:', e.message);
    back({ github_error: e.status ? e.message : 'GitHub sign-in failed.' });
  }
}

// ---------------------------------------------------------------- owner setup (/setup)
function page(title, inner) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#15111d;color:#f2eefa;font:15px/1.6 system-ui,sans-serif;padding:16px}
.card{max-width:620px;width:100%;background:#1f1830;border:2px solid #3d3256;border-radius:12px;padding:28px}
h1{margin:0 0 6px;font-size:22px;color:#ffe14a}p{color:#cfc6e4}code{background:#120e1a;padding:2px 6px;border-radius:5px;word-break:break-all}
input{font:inherit;width:100%;padding:9px 11px;border-radius:8px;border:2px solid #3d3256;background:#120e1a;color:inherit;box-sizing:border-box}
button,.btn{display:inline-block;margin-top:14px;font:inherit;font-weight:700;padding:11px 18px;border-radius:8px;border:0;background:#ffe14a;color:#1d1626;cursor:pointer;text-decoration:none}
ol{padding-left:20px;color:#cfc6e4}.ok{color:#3fb950;font-weight:700}small{color:#a99cc4}
</style></head><body><div class="card">${inner}</div></body></html>`;
}

function setupAllowed(req, url) {
  return isLocalRequest(req) || (SETUP_KEY && url.searchParams.get('key') === SETUP_KEY);
}

async function setupRoutes(req, res, url) {
  const html = (status, body) => res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' }).end(body);
  if (!setupAllowed(req, url)) return html(403, page('Forbidden', '<h1>Owner only</h1><p>Open /setup from the machine running the server, or set SETUP_KEY and use <code>/setup?key=…</code>.</p>'));
  const keyQ = url.searchParams.get('key') ? `?key=${encodeURIComponent(url.searchParams.get('key'))}` : '';

  if (req.method === 'GET' && url.pathname === '/setup') {
    if (app && !url.searchParams.has('redo')) {
      return html(200, page('Gitmon setup', `<h1>GitHub is connected ✅</h1>
        <p>App: <b>${esc(app.name)}</b> <small>(owned by @${esc(app.owner || '?')})</small></p>
        <p>Webhooks arrive ${app.webhook_proxy_url ? `via the dev relay <code>${esc(app.webhook_proxy_url)}</code>` : `at <code>${esc(BASE_URL)}/webhooks/github</code>`}.</p>
        <p>Players connect by clicking <b>Connect GitHub</b> in the game. Nothing else to do.</p>
        <a class="btn" href="/">Back to the game</a>
        <p><small><a href="${esc(app.html_url)}" style="color:#a99cc4">App settings on GitHub</a> · <a href="/setup?redo=1${keyQ ? '&' + keyQ.slice(1) : ''}" style="color:#a99cc4">create a new app</a></small></p>`));
    }
    const suggested = `Gitmon MMO ${crypto.randomBytes(2).toString('hex')}`;
    return html(200, page('Gitmon setup', `<h1>Connect Gitmon to GitHub</h1>
      <p>One click creates a <b>GitHub App</b> for your game. After that, every player just clicks <b>Connect GitHub</b> in the game, and their commits and merged PRs turn into XP automatically, in real time.</p>
      <form method="post" action="/setup/github/start${keyQ}">
        <label>App name <small>(must be unique on GitHub; players see it)</small><input name="name" value="${esc(suggested)}" maxlength="34" required></label>
        <button>Create GitHub App →</button>
      </form>
      <ol><li>GitHub shows the app it's about to create. Click <b>Create GitHub App</b>.</li><li>You're sent back here. Done.</li></ol>
      ${IS_LOCAL_BASE ? '<p><small>Running on localhost: webhooks will reach you through a free smee.io relay. Nothing to install.</small></p>' : ''}`));
  }

  if (req.method === 'POST' && url.pathname === '/setup/github/start') {
    const form = new URLSearchParams(await readBody(req, 4000));
    const name = String(form.get('name') || 'Gitmon MMO').trim().slice(0, 34);
    const proxy = IS_LOCAL_BASE ? await newSmeeChannel() : null;
    const manifest = buildManifest({ baseUrl: BASE_URL, webhookUrl: proxy || `${BASE_URL}/webhooks/github`, name });
    const state = newState({ kind: 'setup', proxy });
    // Auto-submitting form: GitHub's manifest flow requires a browser POST.
    return html(200, page('Creating app…', `<h1>Opening GitHub…</h1>
      <form id="f" method="post" action="https://github.com/settings/apps/new?state=${state}">
        <input type="hidden" name="manifest" value="${esc(JSON.stringify(manifest))}"><button>Continue to GitHub →</button>
      </form><script>document.getElementById('f').submit()</script>`));
  }

  if (req.method === 'GET' && url.pathname === '/setup/github/created') {
    const st = takeState(url.searchParams.get('state'), 'setup');
    if (!st) return html(400, page('Setup', '<h1>Setup link expired</h1><p><a class="btn" href="/setup">Start again</a></p>'));
    try {
      const cfg = await convertManifest(url.searchParams.get('code'));
      cfg.webhook_proxy_url = st.proxy;
      cfg.created_at = new Date().toISOString();
      saveAppConfig(APP_FILE, cfg);
      app = cfg;
      startWebhookRelay();
      console.log(`[setup] GitHub App "${cfg.name}" created (${cfg.html_url})`);
      res.writeHead(302, { Location: '/setup' + keyQ }).end();
    } catch (e) {
      html(500, page('Setup failed', `<h1>Setup failed</h1><p>${esc(e.message)}</p><a class="btn" href="/setup">Try again</a>`));
    }
    return;
  }
  html(404, page('Not found', '<h1>Not found</h1>'));
}

// ---------------------------------------------------------------- HTTP server
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/setup' || url.pathname.startsWith('/setup/')) return await setupRoutes(req, res, url);
    if (req.method === 'GET' && url.pathname === '/auth/github/callback') return await githubCallback(url, res);
    if (req.method === 'POST' && url.pathname === '/webhooks/github') {
      const r = await handleWebhook({
        event: req.headers['x-github-event'],
        delivery: req.headers['x-github-delivery'],
        signature: req.headers['x-hub-signature-256'],
        rawBody: await readBody(req, 25e6),
      });
      return res.writeHead(r.status).end();
    }
  } catch (e) {
    console.error(e);
    if (!res.headersSent) res.writeHead(500).end('Server error');
    return;
  }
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
      // XP earned by webhooks while they were offline.
      const away = p.gitmon.xp - (p.gitmon.seenXp ?? p.gitmon.xp);
      if (away > 0) send(ws, { t: 'toast', text: `While you were away, your commits earned +${away} XP!` });
      store.setSeenXp(p.gitmon.id, p.gitmon.xp);
      p.gitmon.seenXp = p.gitmon.xp;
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

startWebhookRelay();
server.listen(PORT, () => {
  console.log(`Gitmon MMO running at ${BASE_URL}  (db: ${path.relative(__dirname, DB_FILE)}, dev mode: ${DEV_MODE ? 'on' : 'off'})`);
  console.log(app
    ? `GitHub App: "${app.name}". Players connect in-game; XP arrives by webhook.`
    : `GitHub not set up yet. Open ${BASE_URL}/setup (one click).`);
});
