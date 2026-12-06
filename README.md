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

## Set up GitHub (server owner, one time, one click)

Open **http://localhost:3000/setup** and click **Create GitHub App**. GitHub shows the app it's about to create; confirm, and you're sent back. That's it. The app's credentials are saved to `data/github-app.json` (git-ignored).

> Players never see any of this. They just click **Connect GitHub** in the game, sign in, and choose which repos count (private ones too). From then on every push and merged PR levels their Gitmon **automatically, in real time, even while they're offline**.

How it works: a public **GitHub App** with webhooks. GitHub calls the server the instant a player pushes (`push`) or a PR is merged (`pull_request` closed and merged). Each webhook is checked with an HMAC signature, deduplicated by delivery id, and every commit SHA and PR is awarded at most once per GitHub account. Locally, webhooks reach your laptop through a free [smee.io](https://smee.io) relay that the server connects to by itself. When hosted, set `BASE_URL` to your domain and re-run `/setup` (use `SETUP_KEY` to open it remotely); webhooks then go straight to `/webhooks/github`.

## How leveling works

| Action | XP |
|---|---|
| Commit (from a GitHub push) | +10 |
| Merged pull request | +50 |

- XP curve: `xpForLevel(L) = 5·(L−1)²`. Lv 16 ≈ 112 commits, Lv 36 ≈ 612 commits, Lv 100 ≈ 4,900 commits.
- Each Gitmon has 3 forms: it evolves at **Lv 16** and **Lv 36**. Max level is 100.
- **GitHub:** XP arrives by webhook the moment you push or a PR you authored is merged. Pushes count up to 20 new commits each. Connecting also gives a one-time welcome bonus from your public activity of the last 90 days.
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
github-app.js           GitHub App: one-click creation, webhook signatures, smee.io dev relay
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
| `github_accounts` | verified GitHub link + app installation; `github_id` is unique, so one account per character. No tokens stored. |
| `github_awarded` | every commit SHA / PR / event already turned into XP, per GitHub account (no double counting, even after relinking) |
| `webhook_deliveries` | processed webhook ids (GitHub may redeliver) |
| `xp_events` | log of every XP grant (source, kind, count): stats, leaderboards, anti-farming |

Schema changes go in the `MIGRATIONS` array in [db.js](db.js) and run automatically on startup. All SQL lives in `db.js`, so moving to Postgres for a hosted MMO means rewriting just that file. Online players' positions are kept in memory and saved every 15 s and on disconnect; XP and links are written immediately.

## Known prototype limitations / next steps

1. **Bitbucket:** add Bitbucket OAuth the same way (Bitbucket "OAuth consumer").
3. **Anti-farming:** cap daily XP, ignore empty or force-push spam, weight by diff size or review approvals.
4. **Server authority:** the server currently trusts client positions; validate movement before going public.
5. **Production webhooks:** when hosting, use a real HTTPS URL instead of smee.io (smee is for development only).

## Testing XP from real commits

1. In the game, click **Connect GitHub**, sign in, and install the app (pick all repos, or just one to test).
2. Push a commit to one of those repos. Within a couple of seconds `+10 XP` floats over your Gitmon and the server logs `[webhooks] push by @you…`.
3. Close the game, push again, then come back: you'll see "While you were away…".
