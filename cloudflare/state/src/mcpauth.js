// ---- Sign-in for the read-only MCP endpoint (OAuth 2.1, so the Claude app / Claude Duet can connect) ----
// Only STAFF (the same list as the app's sign-in: Gina, the admin, coaches) can approve a connection. Flow:
//   Claude app -> GET /.well-known/oauth-protected-resource + oauth-authorization-server (discovery)
//              -> POST /oauth/register (dynamic client registration; redirect URIs limited to claude.ai / claude.com / the Gemini web callbacks / loopback)
//              -> GET /oauth/authorize (page asks for the staff email) -> POST: emails a one-use link (15 min) if the address is staff
//              -> link opens GET /oauth/confirm (page with an Allow button; the click is a POST so mail scanners can't approve)
//              -> redirect back with a one-use code -> POST /oauth/token (PKCE S256) -> access token (1 h) + rotating refresh token (30 days)
// Tokens are random, stored hashed in R2 (mcp/oauth/*). Removing someone from the staff list cuts their tokens off at the next call.
// Off (404) until the MCP_TOKEN secret exists, same switch as /mcp. The static-token path for Claude Code keeps working.
import { roleOf } from './auth.js';
import { sendEmail, layout, para } from './email.js';

const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const P = 'mcp/oauth/';
const ACCESS_MS = 3600e3, REFRESH_MS = 30 * 86400e3, CODE_MS = 10 * 60e3, LINK_MS = 15 * 60e3;
const rand = (n) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(b => b.toString(16).padStart(2, '0')).join(''); };
export const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(s))))].map(b => b.toString(16).padStart(2, '0')).join('');
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const JH = { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' };
const jres = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: JH });
const page = (title, body, status = 200) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><title>${esc(title)}</title><style>body{margin:0;background:#f4f4f2;font:16px -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111}.w{max-width:440px;margin:0 auto;padding:24px 16px}.h{background:#0a0a0a;color:#D5FF5F;font-weight:800;letter-spacing:.04em;font-size:13px;padding:14px 20px;border-radius:16px 16px 0 0}.c{background:#fff;padding:22px 20px;border-radius:0 0 16px 16px}h1{font-size:20px;margin:0 0 12px}p{line-height:1.45;margin:0 0 12px}input[type=email]{width:100%;box-sizing:border-box;font-size:16px;padding:12px;border:1px solid #ccc;border-radius:10px;margin-bottom:12px}button{font-size:16px;font-weight:700;padding:12px 18px;border-radius:12px;border:0;background:#0a0a0a;color:#D5FF5F;margin-right:8px}button.s{background:#e8e8e4;color:#111}</style></head><body><div class="w"><div class="h">GINA FUCHS ELITE</div><div class="c"><h1>${esc(title)}</h1>${body}</div></div></body></html>`, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } });

// The Gemini web app's callbacks for this server: it registers all six at once. Matched in full: these hosts are shared by many Google projects, so never allow a whole host.
const GEMINI_ID = 'user_bound_custom-mcp-b8ac8408104bb977988ef013';
const GEMINI_REDIRECTS = ['oauth-redirect', 'oauth-redirect-sandbox', 'oauth-redirect-test'].flatMap(h => ['r', 'a'].map(k => `https://${h}.googleusercontent.com/${k}/${GEMINI_ID}`));

// Meta's Muse app callback: exact match only.
const MUSE_REDIRECT = 'https://agent.meta.ai/api/hatch/oauth/callback';

// Redirect URIs a client may register: Claude's hosted callback, the Gemini callbacks above, or a loopback address (Claude Code, Gemini CLI). Nothing else.
export function redirectOk(u) {
  if (GEMINI_REDIRECTS.includes(u) || u === MUSE_REDIRECT) return true;
  let x; try { x = new URL(u); } catch (_) { return false; }
  if (x.hash || x.username || x.password) return false;
  if (x.protocol === 'https:' && x.hostname === 'oauth-redirect.googleusercontent.com') return x.pathname.startsWith('/r/');   // Gemini app custom connectors (per-account /r/user_bound_custom-mcp-<id>)
  if (x.protocol === 'https:') return ['claude.ai', 'www.claude.ai', 'claude.com', 'www.claude.com'].includes(x.hostname);
  return x.protocol === 'http:' && (x.hostname === 'localhost' || x.hostname === '127.0.0.1');
}
const sameRedirect = (reg, given) => {
  if (reg === given) return true;
  try { const a = new URL(reg), b = new URL(given); const loop = a.protocol === 'http:' && (a.hostname === 'localhost' || a.hostname === '127.0.0.1'); return loop && a.hostname === b.hostname && a.pathname === b.pathname && a.protocol === b.protocol; } catch (_) { return false; }   // loopback: port may vary (RFC 8252)
};

export const oauthEnabled = (env) => String(env.MCP_TOKEN || '').length >= 20;
export const resourceMetaUrl = (url) => `${url.origin}/.well-known/oauth-protected-resource`;

// Is this a valid OAuth access token for a current staff member? -> email or ''
export async function oauthAccessEmail(env, token) {
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) return '';
  const t = await getJSON(env, `${P}access/${await sha(token)}.json`);
  if (!t || Date.now() > t.exp) return '';
  return (await roleOf(env, t.email)) ? t.email : '';
}

async function validateAuthParams(env, q) {
  const c = await getJSON(env, `${P}clients/${String(q.client_id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)}.json`);
  if (!c) return { error: 'Unknown app. Remove the connector and add it again.' };
  if (!(c.redirect_uris || []).some(r => sameRedirect(r, q.redirect_uri))) return { error: 'This app’s return address is not registered.' };
  if (!redirectOk(q.redirect_uri)) return { error: 'This return address is not allowed.' };
  if (q.response_type !== 'code') return { error: 'Unsupported request.' };
  if (q.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge || '')) return { error: 'This app did not send a secure sign-in challenge (PKCE).' };
  return { client: c };
}
const back = (uri, params) => { const u = new URL(uri); for (const [k, v] of Object.entries(params)) if (v != null && v !== '') u.searchParams.set(k, v); return new Response(null, { status: 302, headers: { Location: u.toString(), 'cache-control': 'no-store' } }); };
const hidden = (q) => ['client_id', 'redirect_uri', 'response_type', 'code_challenge', 'code_challenge_method', 'state', 'scope'].map(k => `<input type="hidden" name="${k}" value="${esc(q[k] || '')}">`).join('');

async function register(env, req) {
  let b; try { b = JSON.parse(await req.text()); } catch (_) { return jres({ error: 'invalid_client_metadata' }, 400); }
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.map(String).slice(0, 10) : [];
  if (!uris.length || !uris.every(redirectOk)) {
    // Keep the last rejected registration (one object, overwritten) so we can see which return address an app asked for.
    await putJSON(env, `${P}last-rejected.json`, { at: new Date().toISOString(), name: String(b.client_name || '').slice(0, 60), redirect_uris: (Array.isArray(b.redirect_uris) ? b.redirect_uris : []).slice(0, 10).map(u => String(u).slice(0, 300)) });
    return jres({ error: 'invalid_redirect_uri', error_description: 'Redirect URI not allowed' }, 400);
  }
  const day = new Date().toISOString().slice(0, 10), rl = `${P}rl/${day}`;
  const n = Number((await env.STATE.get(rl).then(o => o && o.text())) || 0);
  if (n >= 200) return jres({ error: 'temporarily_unavailable' }, 429);
  await env.STATE.put(rl, String(n + 1));
  const id = rand(16);
  await putJSON(env, `${P}clients/${id}.json`, { redirect_uris: uris, name: String(b.client_name || 'An AI app').slice(0, 60), created: Date.now() });
  // Some clients (Gemini) insist on a secret-style client. We hand one back, but the token step never relies on it: PKCE + the one-use code are the protection.
  const am = ['client_secret_post', 'client_secret_basic'].includes(b.token_endpoint_auth_method) ? b.token_endpoint_auth_method : 'none';
  const out = { client_id: id, client_name: String(b.client_name || 'An AI app').slice(0, 60), redirect_uris: uris, grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: am };
  if (am !== 'none') { out.client_secret = rand(24); out.client_secret_expires_at = 0; }
  return jres(out, 201);
}

async function authorize(env, req, url) {
  const q = req.method === 'POST' ? Object.fromEntries(new URLSearchParams(await req.text())) : Object.fromEntries(url.searchParams);
  const v = await validateAuthParams(env, q);
  if (v.error) return page('Can’t connect', `<p>${esc(v.error)}</p>`, 400);
  if (req.method === 'GET') {
    return page('Connect to GF Elite data', `<p><b>${esc(v.client.name)}</b> wants read-only access to the GF Elite schedule, balances and waitlist. Staff only.</p><form method="post"><p>Enter your staff email and we’ll send a one-time link to approve it.</p><input type="email" name="email" placeholder="you@example.com" autocomplete="email" required>${hidden(q)}<button type="submit">Email me the link</button></form>`);
  }
  const email = String(q.email || '').trim().toLowerCase();
  const done = () => page('Check your email', '<p>If that address is on the staff list, a link is on its way. It works once and expires in 15 minutes. You can close this page.</p>');
  if (!EMAIL_RE.test(email) || !(await roleOf(env, email))) return done();
  const hour = Math.floor(Date.now() / 3600000), rl = `${P}rl/${await sha(email)}_${hour}`;
  const n = Number((await env.STATE.get(rl).then(o => o && o.text())) || 0);
  if (n >= 5) return done();
  await env.STATE.put(rl, String(n + 1));
  const token = rand(32);
  await putJSON(env, `${P}pending/${await sha(token)}.json`, { client_id: q.client_id, redirect_uri: q.redirect_uri, challenge: q.code_challenge, state: q.state || '', email, exp: Date.now() + LINK_MS });
  const link = `${url.origin}/oauth/confirm?t=${token}`;
  const title = 'Approve an AI app for GF Elite data';
  await sendEmail(env, {}, { to: email, subject: title, html: layout(title, para(`${v.client.name} asked to read the GF Elite schedule, balances and waitlist (read-only). Tap the button only if you started this. The link works once and expires in 15 minutes.`), { label: 'Review request', url: link }, { footer: 'This is a security email. If you did not expect it, you can ignore it or reply to let us know.' }), text: `${title}\n\n${link}\n\nOnly if you started this. Expires in 15 minutes.`, type: 'alert' });
  return done();
}

async function confirm(env, req, url) {
  const t = req.method === 'POST' ? new URLSearchParams(await req.text()) : url.searchParams;
  const token = String(t.get('t') || ''), deny = t.get('deny');
  if (!/^[a-f0-9]{64}$/.test(token)) return page('Link not valid', '<p>That link is not valid. Start again from the app.</p>', 400);
  const key = `${P}pending/${await sha(token)}.json`;
  const p = await getJSON(env, key);
  if (!p || Date.now() > p.exp) { await env.STATE.delete(key); return page('Link expired', '<p>That link expired or was already used. Start again from the app.</p>', 400); }
  const c = await getJSON(env, `${P}clients/${String(p.client_id).replace(/[^a-zA-Z0-9_-]/g, '')}.json`);
  if (req.method === 'GET') return page('Allow read-only access?', `<p><b>${esc((c && c.name) || 'An AI app')}</b> will be able to read the GF Elite schedule, balances and waitlist as <b>${esc(p.email)}</b>. It can’t change anything, and it never sees phone numbers, emails, or card details. Names show as first name + last initial.</p><form method="post"><input type="hidden" name="t" value="${esc(token)}"><button type="submit">Allow</button><button class="s" type="submit" name="deny" value="1">Cancel</button></form>`);
  await env.STATE.delete(key);                                         // one use
  if (deny) return back(p.redirect_uri, { error: 'access_denied', state: p.state });
  if (!(await roleOf(env, p.email))) return back(p.redirect_uri, { error: 'access_denied', state: p.state });
  const code = rand(32);
  await putJSON(env, `${P}codes/${await sha(code)}.json`, { client_id: p.client_id, redirect_uri: p.redirect_uri, challenge: p.challenge, email: p.email, exp: Date.now() + CODE_MS });
  return back(p.redirect_uri, { code, state: p.state });
}

async function issue(env, email, client_id) {
  const access = rand(32), refresh = rand(32);
  await putJSON(env, `${P}access/${await sha(access)}.json`, { email, client_id, exp: Date.now() + ACCESS_MS });
  await putJSON(env, `${P}refresh/${await sha(refresh)}.json`, { email, client_id, exp: Date.now() + REFRESH_MS });
  return jres({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_MS / 1000, refresh_token: refresh, scope: 'mcp' });
}
const bad = (error, status = 400) => jres({ error }, status);

async function token(env, req) {
  const f = new URLSearchParams(await req.text());
  const gt = f.get('grant_type');
  if (gt === 'authorization_code') {
    const code = String(f.get('code') || ''), key = `${P}codes/${await sha(code)}.json`;
    const c = await getJSON(env, key);
    await env.STATE.delete(key);                                       // one use
    if (!c || Date.now() > c.exp || c.client_id !== f.get('client_id')) return bad('invalid_grant');
    if (f.get('redirect_uri') !== c.redirect_uri) return bad('invalid_grant');
    const v = String(f.get('code_verifier') || '');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(v) || b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))) !== c.challenge) return bad('invalid_grant');
    if (!(await roleOf(env, c.email))) return bad('invalid_grant');
    return issue(env, c.email, c.client_id);
  }
  if (gt === 'refresh_token') {
    const key = `${P}refresh/${await sha(f.get('refresh_token') || '')}.json`;
    const r = await getJSON(env, key);
    await env.STATE.delete(key);                                       // rotate
    if (!r || Date.now() > r.exp || (f.get('client_id') && f.get('client_id') !== r.client_id)) return bad('invalid_grant');
    if (!(await roleOf(env, r.email))) return bad('invalid_grant');
    return issue(env, r.email, r.client_id);
  }
  return bad('unsupported_grant_type');
}

export async function oauthRoute(env, req, url, parts) {
  if (!oauthEnabled(env)) return new Response('Not found', { status: 404 });
  const o = url.origin;
  if (parts[0] === '.well-known' && req.method === 'GET') {
    if (parts[1] === 'oauth-protected-resource') return jres({ resource: `${o}/mcp`, authorization_servers: [o], bearer_methods_supported: ['header'], scopes_supported: ['mcp'], resource_name: 'GF Elite (read-only)' });
    if (parts[1] === 'oauth-authorization-server') return jres({ issuer: o, authorization_endpoint: `${o}/oauth/authorize`, token_endpoint: `${o}/oauth/token`, registration_endpoint: `${o}/oauth/register`, response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'], scopes_supported: ['mcp'] });
    return new Response('Not found', { status: 404 });
  }
  const p = parts[1] || '';
  if (p === 'register' && req.method === 'POST') return register(env, req);
  if (p === 'authorize' && (req.method === 'GET' || req.method === 'POST')) return authorize(env, req, url);
  if (p === 'confirm' && (req.method === 'GET' || req.method === 'POST')) return confirm(env, req, url);
  if (p === 'token' && req.method === 'POST') return token(env, req);
  return new Response('Not found', { status: 404 });
}
