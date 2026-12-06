// Persistence layer. SQLite (built into Node 24) for now; every query lives in this file,
// so moving to Postgres later means rewriting only this module.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

const MIGRATIONS = [
  // v1: initial schema
  `
  CREATE TABLE players (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL UNIQUE COLLATE NOCASE,
    gender      TEXT NOT NULL CHECK (gender IN ('male','female')),
    skin        TEXT NOT NULL,
    hair        TEXT NOT NULL,
    shirt       TEXT NOT NULL,
    x           REAL NOT NULL,
    y           REAL NOT NULL,
    dir         TEXT NOT NULL DEFAULT 'down',
    created_at  INTEGER NOT NULL
  );

  -- Login sessions. Only a hash of the token is stored.
  CREATE TABLE sessions (
    token_hash  TEXT PRIMARY KEY,
    player_id   TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    created_at  INTEGER NOT NULL
  );

  -- A player can own many gitmons later; exactly one is active (follows them).
  CREATE TABLE gitmons (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id   TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    species     TEXT NOT NULL,
    nickname    TEXT,
    xp          INTEGER NOT NULL DEFAULT 0,
    is_active   INTEGER NOT NULL DEFAULT 1,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX gitmons_player ON gitmons(player_id);

  -- Verified (OAuth) GitHub connection. github_id is unique: one GitHub account per character.
  CREATE TABLE github_accounts (
    player_id    TEXT PRIMARY KEY REFERENCES players(id) ON DELETE CASCADE,
    github_id    INTEGER NOT NULL UNIQUE,
    username     TEXT NOT NULL,
    access_token TEXT NOT NULL,
    last_sync    INTEGER NOT NULL DEFAULT 0,
    linked_at    INTEGER NOT NULL
  );

  -- GitHub events already turned into XP (prevents double counting).
  CREATE TABLE github_seen_events (
    player_id   TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    event_id    TEXT NOT NULL,
    PRIMARY KEY (player_id, event_id)
  );

  -- Every XP grant, for stats, leaderboards and anti-farming rules later.
  CREATE TABLE xp_events (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    player_id   TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    gitmon_id   INTEGER NOT NULL REFERENCES gitmons(id) ON DELETE CASCADE,
    source      TEXT NOT NULL,          -- 'github' | 'dev' | 'import'
    kind        TEXT NOT NULL,          -- 'commit' | 'pr_merged'
    count       INTEGER NOT NULL,
    xp          INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX xp_events_player ON xp_events(player_id, kind);
  `,
  // v2: GitHub App + webhooks
  `
  -- XP the player has already been shown (the rest is "while you were away").
  ALTER TABLE gitmons ADD COLUMN seen_xp INTEGER NOT NULL DEFAULT 0;
  UPDATE gitmons SET seen_xp = xp;

  -- Which GitHub App installation delivers this player's webhooks.
  ALTER TABLE github_accounts ADD COLUMN installation_id INTEGER;
  -- We no longer keep GitHub tokens at all: identity is verified once, XP arrives by webhook.
  UPDATE github_accounts SET access_token = '';

  -- Everything ever turned into XP, keyed by GitHub account (not character), so
  -- unlinking/relinking or a second character can't earn the same commit twice.
  -- key: 'ev:<feed event id>' | 'c:<commit sha>' | 'pr:<pull request id>'
  CREATE TABLE github_awarded (
    github_id  INTEGER NOT NULL,
    key        TEXT NOT NULL,
    PRIMARY KEY (github_id, key)
  );
  INSERT OR IGNORE INTO github_awarded (github_id, key)
    SELECT a.github_id, 'ev:' || s.event_id FROM github_seen_events s JOIN github_accounts a ON a.player_id = s.player_id;
  DROP TABLE github_seen_events;

  -- Webhook deliveries already processed (GitHub may redeliver).
  CREATE TABLE webhook_deliveries (
    id           TEXT PRIMARY KEY,
    received_at  INTEGER NOT NULL
  );
  `,
];

export function openStore(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');

  // --- migrations
  const version = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = version; v < MIGRATIONS.length; v++) {
    tx(() => { db.exec(MIGRATIONS[v]); db.exec(`PRAGMA user_version = ${v + 1}`); });
    console.log(`[db] migrated to v${v + 1}`);
  }

  function tx(fn) {
    db.exec('BEGIN');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  }

  const q = {
    insertPlayer: db.prepare(`INSERT INTO players (id,name,gender,skin,hair,shirt,x,y,dir,created_at)
                              VALUES (:id,:name,:gender,:skin,:hair,:shirt,:x,:y,:dir,:created_at)`),
    insertGitmon: db.prepare(`INSERT INTO gitmons (player_id,species,nickname,xp,is_active,created_at)
                              VALUES (?,?,?,?,1,?)`),
    insertSession: db.prepare('INSERT INTO sessions (token_hash,player_id,created_at) VALUES (?,?,?)'),
    sessionPlayer: db.prepare('SELECT player_id FROM sessions WHERE token_hash = ?'),
    nameTaken: db.prepare('SELECT 1 FROM players WHERE name = ?'),
    player: db.prepare('SELECT * FROM players WHERE id = ?'),
    activeGitmon: db.prepare('SELECT id,species,nickname,xp,seen_xp FROM gitmons WHERE player_id = ? AND is_active = 1'),
    github: db.prepare('SELECT github_id,username,installation_id,last_sync FROM github_accounts WHERE player_id = ?'),
    playerByGithub: db.prepare('SELECT player_id FROM github_accounts WHERE github_id = ?'),
    setInstallation: db.prepare('UPDATE github_accounts SET installation_id = ? WHERE github_id = ?'),
    clearInstallation: db.prepare('UPDATE github_accounts SET installation_id = NULL WHERE installation_id = ?'),
    setSeenXp: db.prepare('UPDATE gitmons SET seen_xp = ? WHERE id = ?'),
    insertDelivery: db.prepare('INSERT OR IGNORE INTO webhook_deliveries (id, received_at) VALUES (?, ?)'),
    githubOwner: db.prepare(`SELECT p.id, p.name FROM github_accounts g JOIN players p ON p.id = g.player_id
                             WHERE g.github_id = ? AND g.player_id != ?`),
    stats: db.prepare(`SELECT kind, COALESCE(SUM(count),0) n FROM xp_events WHERE player_id = ? GROUP BY kind`),
    savePos: db.prepare('UPDATE players SET x = ?, y = ?, dir = ? WHERE id = ?'),
    setXp: db.prepare('UPDATE gitmons SET xp = ? WHERE id = ?'),
    insertXpEvent: db.prepare(`INSERT INTO xp_events (player_id,gitmon_id,source,kind,count,xp,created_at)
                               VALUES (?,?,?,?,?,?,?)`),
    upsertGithub: db.prepare(`INSERT INTO github_accounts (player_id,github_id,username,access_token,installation_id,last_sync,linked_at)
                              VALUES (?,?,?,'',?,0,?)
                              ON CONFLICT(player_id) DO UPDATE SET github_id=excluded.github_id, username=excluded.username,
                                installation_id=COALESCE(excluded.installation_id, github_accounts.installation_id),
                                linked_at=excluded.linked_at`),
    deleteGithub: db.prepare('DELETE FROM github_accounts WHERE player_id = ?'),
    markAwarded: db.prepare('INSERT OR IGNORE INTO github_awarded (github_id,key) VALUES (?,?)'),
    setLastSync: db.prepare('UPDATE github_accounts SET last_sync = ? WHERE player_id = ?'),
  };

  const store = {
    db,
    tx,

    // Returns the full player view used by the game server, or null.
    loadPlayer(id) {
      const p = q.player.get(id);
      if (!p) return null;
      const g = q.activeGitmon.get(id);
      const gh = q.github.get(id);
      const stats = { commits: 0, prs: 0 };
      for (const r of q.stats.all(id)) {
        if (r.kind === 'commit') stats.commits = r.n;
        if (r.kind === 'pr_merged') stats.prs = r.n;
      }
      return {
        id: p.id, name: p.name, gender: p.gender, skin: p.skin, hair: p.hair, shirt: p.shirt,
        x: p.x, y: p.y, dir: p.dir,
        gitmon: { id: g.id, species: g.species, nickname: g.nickname, xp: g.xp, seenXp: g.seen_xp },
        github: gh ? { id: gh.github_id, username: gh.username, installationId: gh.installation_id, lastSync: gh.last_sync } : null,
        stats,
      };
    },

    playerIdForToken(token) {
      return token ? q.sessionPlayer.get(sha256(token))?.player_id ?? null : null;
    },

    nameTaken: (name) => !!q.nameTaken.get(name),

    // Creates player + starter gitmon + session. Returns the session token.
    createPlayer(p, gitmon, token = crypto.randomBytes(24).toString('hex')) {
      const now = Date.now();
      tx(() => {
        q.insertPlayer.run({ ...p, created_at: p.created_at ?? now });
        q.insertGitmon.run(p.id, gitmon.species, gitmon.nickname ?? null, gitmon.xp ?? 0, now);
        q.insertSession.run(sha256(token), p.id, now);
      });
      return token;
    },

    savePosition: (id, x, y, dir) => q.savePos.run(x, y, dir, id),

    // Sets the gitmon's new XP and logs the grant atomically.
    recordXp(playerId, gitmonId, newXp, { source, kind, count, xp }) {
      tx(() => {
        q.setXp.run(newXp, gitmonId);
        q.insertXpEvent.run(playerId, gitmonId, source, kind, count, xp, Date.now());
      });
    },

    githubOwnedByOther: (githubId, playerId) => q.githubOwner.get(githubId, playerId) ?? null,

    linkGithub: (playerId, { githubId, username, installationId = null }) =>
      q.upsertGithub.run(playerId, githubId, username, installationId, Date.now()),

    unlinkGithub: (playerId) => q.deleteGithub.run(playerId),

    playerIdForGithub: (githubId) => q.playerByGithub.get(githubId)?.player_id ?? null,
    setInstallation: (githubId, installationId) => q.setInstallation.run(installationId, githubId),
    clearInstallation: (installationId) => q.clearInstallation.run(installationId),
    setSeenXp: (gitmonId, xp) => q.setSeenXp.run(xp, gitmonId),

    // Marks keys as awarded for a GitHub account; returns the set of keys that were new.
    markAwarded(githubId, keys) {
      const fresh = new Set();
      tx(() => { for (const k of keys) if (q.markAwarded.run(githubId, k).changes) fresh.add(k); });
      return fresh;
    },

    // True the first time a webhook delivery id is seen.
    firstDelivery: (id) => q.insertDelivery.run(id, Date.now()).changes === 1,

    setLastSync: (playerId, t) => q.setLastSync.run(t, playerId),
  };

  return store;
}

// One-time import of the old JSON save file (data/db.json) into SQLite.
export function importLegacyJson(store, jsonFile) {
  if (!fs.existsSync(jsonFile)) return;
  let legacy;
  try { legacy = JSON.parse(fs.readFileSync(jsonFile, 'utf8')); } catch { return; }
  let n = 0;
  for (const p of Object.values(legacy.players || {})) {
    if (store.loadPlayer(p.id) || store.nameTaken(p.name)) continue;
    store.createPlayer(
      { id: p.id, name: p.name, gender: p.gender, skin: p.skin, hair: p.hair, shirt: p.shirt, x: p.x, y: p.y, dir: p.dir || 'down', created_at: p.createdAt },
      { species: p.gitmon.species, nickname: p.gitmon.nickname, xp: p.gitmon.xp },
      p.token, // keeps the player logged in on their existing browser
    );
    const g = store.loadPlayer(p.id).gitmon;
    if (p.stats?.commits) store.recordXp(p.id, g.id, g.xp, { source: 'import', kind: 'commit', count: p.stats.commits, xp: 0 });
    if (p.stats?.prs) store.recordXp(p.id, g.id, g.xp, { source: 'import', kind: 'pr_merged', count: p.stats.prs, xp: 0 });
    n++;
  }
  fs.renameSync(jsonFile, jsonFile + '.imported');
  console.log(`[db] imported ${n} player(s) from ${path.basename(jsonFile)}`);
}
