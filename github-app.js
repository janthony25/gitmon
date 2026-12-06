// GitHub App plumbing: config storage, one-click creation (manifest flow),
// webhook signature checks, and a smee.io relay so webhooks reach a laptop during development.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const GH_HEADERS = { 'User-Agent': 'gitmon-mmo', Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };

// ---------------------------------------------------------------- config (data/github-app.json, git-ignored)
export function loadAppConfig(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    return c.client_id && c.client_secret && c.webhook_secret && c.slug ? c : null;
  } catch { return null; }
}

export function saveAppConfig(file, cfg) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

// ---------------------------------------------------------------- manifest (what GitHub creates on one click)
export function buildManifest({ baseUrl, webhookUrl, name }) {
  return {
    name,
    url: baseUrl,
    description: 'Gitmon MMO: your commits and merged PRs level up your Gitmon companion.',
    public: true, // any GitHub user can install it (it's an MMO)
    hook_attributes: { url: webhookUrl, active: true },
    redirect_url: `${baseUrl}/setup/github/created`, // where GitHub returns after creating the app
    callback_urls: [`${baseUrl}/auth/github/callback`], // where players return after connecting
    request_oauth_on_install: true, // installing also proves who the player is
    setup_on_update: true,
    default_permissions: { contents: 'read', pull_requests: 'read', metadata: 'read' },
    default_events: ['push', 'pull_request'],
  };
}

// Exchange the one-time code from the manifest flow for the app's credentials.
export async function convertManifest(code) {
  const res = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: 'POST', headers: GH_HEADERS,
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.message || `GitHub responded ${res.status}`);
  return {
    id: body.id, slug: body.slug, name: body.name, html_url: body.html_url, owner: body.owner?.login,
    client_id: body.client_id, client_secret: body.client_secret, webhook_secret: body.webhook_secret, pem: body.pem,
  };
}

// Get a smee.io channel (GitHub's recommended webhook relay for local development).
export async function newSmeeChannel() {
  const res = await fetch('https://smee.io/new', { method: 'HEAD', redirect: 'manual' });
  const loc = res.headers.get('location');
  if (!loc) throw new Error('Could not create a smee.io channel');
  return new URL(loc, 'https://smee.io').toString();
}

// ---------------------------------------------------------------- webhooks
export function verifySignature(secret, rawBody, signature) {
  if (!signature || !signature.startsWith('sha256=')) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Subscribes to a smee.io channel (Server-Sent Events) and hands each webhook to `onDelivery`.
// Reconnects forever with backoff. Returns a stop() function.
export function startSmeeRelay(channelUrl, onDelivery, log = console) {
  let stopped = false, ctrl = null, backoff = 1000;
  (async function loop() {
    while (!stopped) {
      try {
        ctrl = new AbortController();
        const res = await fetch(channelUrl, { headers: { Accept: 'text/event-stream' }, signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(`smee responded ${res.status}`);
        log.log(`[webhooks] listening via ${channelUrl}`);
        backoff = 1000;
        const decoder = new TextDecoder();
        let buf = '';
        for await (const chunk of res.body) {
          buf += decoder.decode(chunk, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) !== -1) {
            const block = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let event = 'message', data = '';
            for (const line of block.split('\n')) {
              if (line.startsWith('event:')) event = line.slice(6).trim();
              else if (line.startsWith('data:')) data += line.slice(5).trim();
            }
            if (event !== 'message' || !data) continue; // 'ready' / 'ping'
            try {
              const d = JSON.parse(data);
              if (!d['x-github-event']) continue;
              await onDelivery({
                event: d['x-github-event'],
                delivery: d['x-github-delivery'],
                signature: d['x-hub-signature-256'],
                rawBody: JSON.stringify(d.body), // smee re-serialises; GitHub's body is compact JSON, so this matches
              });
            } catch (e) { log.warn('[webhooks] bad relay message:', e.message); }
          }
        }
        throw new Error('stream ended');
      } catch (e) {
        if (stopped) return;
        log.warn(`[webhooks] relay disconnected (${e.message}); retrying in ${backoff / 1000}s`);
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  })();
  return () => { stopped = true; ctrl?.abort(); };
}
