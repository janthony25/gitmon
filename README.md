# Gitmon MMO (prototype)

A 2D browser MMO for developers. Create a character, pick a Gitmon companion, and level it up by **shipping code**: commits and merged PRs.

## Run it

```bash
npm install
npm start          # http://localhost:3000
```

- **Move:** WASD / arrow keys · **Read signs / doors:** E · **Chat:** Enter
- **Test multiplayer on one machine:** open `http://localhost:3000/?slot=2` in another tab (each `slot` is a separate login).
- **Start over:** "New character / log out" in the HUD. Stop the server and delete `data/gitmon.db*` to wipe the whole world.

## Set up GitHub sign-in (server owner, one time, ~2 min)

> **Players never touch this.** Players just click **Connect GitHub** in the game, log in on github.com and approve. These keys are the *game's* identity at GitHub, the same way every site with a "Sign in with GitHub" button has one registered app. You set them once on the server; every player then connects through the game.

1. Go to https://github.com/settings/applications/new and create an OAuth App:
   - **Homepage URL:** `http://localhost:3000`
   - **Authorization callback URL:** `http://localhost:3000/auth/github/callback`
2. Copy the **Client ID**, then click **Generate a new client secret**.
3. Copy `.env.example` to `.env` and paste both values in.
4. Restart the server (`npm start`).

`.env` is git-ignored. Never commit the secret. When you deploy, register a second OAuth App (or edit this one) with your real domain and set `BASE_URL` to match.

## How leveling works

| Action | XP |
|---|---|
| Commit (from a GitHub push) | +10 |
| Merged pull request | +50 |

- XP curve: `xpForLevel(L) = 5·(L−1)²`. Lv 16 ≈ 112 commits, Lv 36 ≈ 612 commits, Lv 100 ≈ 4,900 commits.
- Each Gitmon has 3 forms: it evolves at **Lv 16** and **Lv 36**. Max level is 100.
- **GitHub:** players click **Connect GitHub**, sign in on github.com and approve the app (OAuth). The server only trusts the account GitHub vouches for, and one GitHub account can be connected to only one character. It then reads that user's activity feed (last 90 days, up to 300 events), awards XP for unseen pushes and merged PRs, and re-syncs online players every 5 minutes. Manual sync has a 60 s cooldown. Disconnecting revokes the app's access on GitHub too.
- **Dev mode** (on by default) shows "+1 commit / +10 commits / +1 merged PR" buttons for testing. Disable with `DEV_MODE=0`.

## Gitmons

| Line | Type | Lv 1 → Lv 16 → Lv 36 |
|---|---|---|
| Bytling | Fire | Bytling → Bytorch → Kilobyrn |
| Gitpup | Normal | Gitpup → Branchound → Mergewolf |
| Nullfin | Water | Nullfin → Pointeel → Segfaultidon |
| Forklet | Grass | Forklet → Forkvine → Repotree |
| Bugbit | Bug | Bugbit → Debuggle → Stackmoth |

All art is generated in code ([public/js/sprites.js](public/js/sprites.js)); there are no image assets.

## Layout

```
server.js               HTTP + REST API + WebSocket world server, GitHub OAuth + sync
db.js                   database layer: schema, migrations, every SQL query (SQLite)
public/shared/data.js   species, XP curve, evolution rules (shared by server & client)
public/js/sprites.js    procedural pixel art (characters, gitmons, tiles, buildings)
public/js/world.js      Commitville town map + collision
public/js/game.js       client: creation screen, game loop, rendering, networking, HUD
```

## Database

SQLite, built into Node 24 (`node:sqlite`), so there's nothing to install. The file lives at `data/gitmon.db` (override with `DB_FILE=...`).

| Table | Holds |
|---|---|
| `players` | character look, name (unique), last position |
| `sessions` | login sessions (SHA-256 of the token only) |
| `gitmons` | each player's gitmons and XP (one active; ready for owning several) |
| `github_accounts` | verified GitHub link: `github_id` is unique, so one account per character |
| `github_seen_events` | GitHub events already turned into XP (no double counting) |
| `xp_events` | log of every XP grant (source, kind, count): stats, leaderboards, anti-farming |

Schema changes go in the `MIGRATIONS` array in [db.js](db.js) and run automatically on startup. All SQL lives in `db.js`, so moving to Postgres for a hosted MMO means rewriting just that file. Online players' positions are kept in memory and saved every 15 s and on disconnect; XP and links are written immediately.

## Known prototype limitations / next steps

1. **Bitbucket:** add Bitbucket OAuth the same way (Bitbucket "OAuth consumer").
2. **Real-time XP:** use GitHub App/repo **webhooks** (`push`, `pull_request.closed && merged`) instead of polling the events feed. They're instant, include private repos (with permission), and give exact commit counts. GitHub trimmed commit lists from the public events feed, so some pushes may count as one commit.
3. **Anti-farming:** cap daily XP, ignore empty or force-push spam, weight by diff size or review approvals.
4. **Server authority:** the server currently trusts client positions; validate movement before going public.
5. **Encrypt stored GitHub tokens** before going public.

## Testing XP from real commits

1. Connect GitHub in the game (top-left panel).
2. Push a commit to any **public** repo on that account.
3. GitHub publishes the push to its activity feed after a delay (usually a few minutes, occasionally longer).
4. While you're online, the server re-syncs every 5 minutes; or click **Sync** (60 s cooldown). You'll see `+10 XP` float above your Gitmon.

Private-repo activity doesn't count yet: the app only requests public data. That's what webhooks are for (see next steps).
