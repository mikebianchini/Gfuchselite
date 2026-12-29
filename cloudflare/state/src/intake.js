// Private athlete intake links (Dec 2026).
// Gina makes a link in the app (POST /intake-admin/create, staff only) and sends it to one family.
// The family opens https://data.gfuchselite.com/intake/<token>, fills in the form, and submits ONCE: the link then shows
// "already used" (it also stops working after INTAKE_DAYS, default 14). The submission waits in R2 until Gina approves or
// declines it in the app, which creates the athlete. Nothing about the family is logged; resolved requests are deleted.
//
// Website request form (Dec 29 2026): https://data.gfuchselite.com/join is the same form with no token, linked from the
// landing page. Anyone can send it, so it is rate limited per IP and capped per day; requests wait for approval as above.
//
// R2 keys: intake/links/<token>.json, intake/used/<token> (created only if absent = single use), intake/subs/<id>.json,
// intake/rl/<hash>-<hour> (rate-limit counters).
import { sendEmail, layout, para, plainText, coachEmail, COACH_FOOTER } from './email.js';
import { renderKind } from './emailtpl.js';
import { staffFromReq } from './auth.js';

const TOK = /^[a-z0-9]{32}$/;
const SUB_ID = /^[a-z0-9]{10,40}$/;
const ROW = 'rows/main_v2.json';
export const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const getJSON = async (env, key) => { const o = await env.STATE.get(key); return o ? o.json() : null; };
const putJSON = (env, key, obj) => env.STATE.put(key, JSON.stringify(obj), { httpMetadata: { contentType: 'application/json' } });
const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, n);
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const days = (env) => Math.max(1, Math.min(60, Number(env.INTAKE_DAYS || 14)));
const randTok = () => { const a = new Uint8Array(32); crypto.getRandomValues(a); return Array.from(a, b => (b % 36).toString(36)).join(''); };
const sha = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');
const SITE = 'https://www.gfuchselite.com/';
const APP = (env) => String(env.APP_URL || 'https://app.gfuchselite.com/').replace(/\/?$/, '/');

// At most `max` requests per IP per hour (the IP is hashed, never stored raw).
async function limited(env, req, scope, max) {
  const ip = req.headers.get('CF-Connecting-IP') || 'x';
  const key = `intake/rl/${(await sha(scope + ip)).slice(0, 24)}-${Math.floor(Date.now() / 3600000)}`;
  const cur = Number((await getJSON(env, key) || {}).n || 0);
  if (cur >= max) return true;
  await putJSON(env, key, { n: cur + 1 });
  return false;
}

// The logo is inlined (data URI) so the public page never depends on another host being reachable.
const LOGO = 'data:image/svg+xml;base64,PHN2ZyB2ZXJzaW9uPSIxLjEiIGlkPSJMYXllcl8xIiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHhtbG5zOnhsaW5rPSJodHRwOi8vd3d3LnczLm9yZy8xOTk5L3hsaW5rIiB4PSIwcHgiIHk9IjBweCIKCSB2aWV3Qm94PSIwIDAgNjQ4IDI1MiIgc3R5bGU9ImVuYWJsZS1iYWNrZ3JvdW5kOm5ldyAwIDAgNjQ4IDI1MjsiIHhtbDpzcGFjZT0icHJlc2VydmUiPgo8c3R5bGUgdHlwZT0idGV4dC9jc3MiPgoJLnN0MHtmaWxsOm5vbmU7c3Ryb2tlOiMwMTAxMDE7c3Ryb2tlLXdpZHRoOjU7c3Ryb2tlLW1pdGVybGltaXQ6MTA7fQoJLnN0MXtmaWxsOiMwMTAxMDE7fQo8L3N0eWxlPgo8bGluZSBjbGFzcz0ic3QwIiB4MT0iMjA3LjYyIiB5MT0iMC45NCIgeDI9IjIwNy42MiIgeTI9IjI1MS4wNiIvPgo8Zz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0yNDQuMzIsNzEuMTFjLTEuMTQsMC0xLjk2LTAuMi0yLjQ3LTAuNmMtMC41LTAuNC0wLjc2LTEuMDItMC43Ni0xLjg1YzAtMC40MywwLjA3LTAuOTMsMC4yLTEuNTFsMy4xMi0xNC44MQoJCWMwLjI5LTEuMzQsMC43OC0yLjM0LDEuNDgtMi45OWMwLjY5LTAuNjUsMS43Ny0wLjk3LDMuMjItMC45N2gxNC4wNGwtMC45NCw0LjUzSDI1MC40Yy0wLjQ1LDAtMC43NiwwLjA4LTAuOTIsMC4yNAoJCWMtMC4xNywwLjE2LTAuMzEsMC40OS0wLjQyLDEuMDFsLTIuNDUsMTEuNTljLTAuMDUsMC4yMi0wLjA3LDAuMzctMC4wNywwLjQ0YzAsMC4yMiwwLjA3LDAuMzgsMC4yLDAuNDUKCQljMC4xMywwLjA4LDAuMzcsMC4xMiwwLjcxLDAuMTJoNy4yOWwxLjExLTUuMTdoLTQuNWwwLjc3LTMuNjZoOS4yN2wtMi43OSwxMy4ySDI0NC4zMnoiLz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0yNjIuMjksNzEuMTFsMy41OS0xNi45OWg0LjdsLTMuNTksMTYuOTlIMjYyLjI5eiBNMjY2LjMyLDUyLjFsMS4wNy01LjFoNC43NGwtMS4wNyw1LjFIMjY2LjMyeiIvPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTI4NC4yMiw3MS4xMWwyLjUyLTExLjk5YzAuMDQtMC4yMiwwLjA3LTAuMzYsMC4wNy0wLjRjMC0wLjM2LTAuMjgtMC41NC0wLjg0LTAuNTRoLTcuMDIKCQljLTAuMzQsMC0wLjU4LDAuMDYtMC43NCwwLjE4Yy0wLjE2LDAuMTItMC4yOCwwLjM4LTAuMzcsMC43NmwtMi41MiwxMS45OWgtNC43bDMuNTktMTYuOTloNC41M2wtMC40LDEuODUKCQljMC44MS0xLjIzLDEuOTEtMS44NSwzLjMyLTEuODVoNy42MmMwLjkyLDAsMS41OCwwLjE2LDIsMC40N2MwLjQxLDAuMzEsMC42MiwwLjg0LDAuNjIsMS41OGMwLDAuNDMtMC4wNSwwLjg1LTAuMTMsMS4yOAoJCWwtMi44OSwxMy42N0gyODQuMjJ6Ii8+Cgk8cGF0aCBjbGFzcz0ic3QxIiBkPSJNMjk1LjMzLDcxLjExYy0wLjg1LDAtMS40Ny0wLjE2LTEuODUtMC40OWMtMC4zOC0wLjMyLTAuNTctMC44MS0wLjU3LTEuNDZjMC0wLjMxLDAuMDYtMC43MywwLjE3LTEuMjQKCQlsMC44NC00LjAzYzAuMTMtMC42MywwLjI5LTEuMTUsMC40Ny0xLjU4YzAuMTgtMC40MywwLjQtMC43NiwwLjY3LTEuMDFjMC4yNy0wLjI1LDAuNTktMC40MiwwLjk3LTAuNTIKCQljMC4zOC0wLjEsMC44NC0wLjE1LDEuMzgtMC4xNWg4LjYzbC0wLjYsMi44OWgtNi4xOGMtMC4zMSwwLTAuNTQsMC4wNi0wLjY3LDAuMTdjLTAuMTMsMC4xMS0wLjI0LDAuMzUtMC4zLDAuNzFsLTAuMzcsMS43OAoJCWMtMC4wMiwwLjExLTAuMDQsMC4yLTAuMDUsMC4yN2MtMC4wMSwwLjA3LTAuMDIsMC4xMy0wLjAyLDAuMmMwLDAuMjksMC4yMSwwLjQ0LDAuNjQsMC40NGg3Ljg2bDEuNzgtOC4zMwoJCWMwLjAyLTAuMDksMC4wMy0wLjIxLDAuMDMtMC4zN2MwLTAuMTgtMC4wNi0wLjMyLTAuMTctMC40MmMtMC4xMS0wLjEtMC4zMi0wLjE1LTAuNjQtMC4xNWgtMTEuNTJsMC43Ny0zLjY5aDEzLjkKCQljMC45OCwwLDEuNjgsMC4xNiwyLjA4LDAuNDljMC40LDAuMzIsMC42LDAuODMsMC42LDEuNTNjMCwwLjMxLTAuMDYsMC43NS0wLjE3LDEuMzFsLTIuODksMTMuNjdIMjk1LjMzeiIvPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTMzMC4xNiw2Mi4wOGwtMS45MSw5LjAzaC01LjI3bDMuNTMtMTYuNTloNS4yN2wtMC44MSwzLjc2aDguNTZsLTAuODEsMy43OUgzMzAuMTZ6IE0zMjYuODMsNTIuODRsMC45NC00LjQ3CgkJaDE2LjgybC0wLjk0LDQuNDdIMzI2LjgzeiIvPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTM1NS44NSw3MS4xMWwwLjM3LTEuODFjLTAuNDMsMC42NS0wLjksMS4xMS0xLjQzLDEuMzljLTAuNTMsMC4yOC0xLjE1LDAuNDItMS44NiwwLjQyaC03LjM5CgkJYy0wLjksMC0xLjU2LTAuMTYtMi0wLjQ3Yy0wLjQ0LTAuMzEtMC42NS0wLjg0LTAuNjUtMS41OGMwLTAuMzQsMC4wNi0wLjc2LDAuMTctMS4yOGwyLjg5LTEzLjY3aDQuN2wtMi41NSwxMS45OQoJCWMtMC4wNSwwLjIyLTAuMDcsMC4zNy0wLjA3LDAuNDRjMCwwLjM2LDAuMjcsMC41NCwwLjgxLDAuNTRoNi43NWMwLjM2LDAsMC42Mi0wLjA3LDAuNzctMC4yYzAuMTYtMC4xMywwLjI4LTAuMzksMC4zNy0wLjc3CgkJbDIuNTUtMTEuOTloNC43bC0zLjU5LDE2Ljk5SDM1NS44NXoiLz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0zNjYuOTYsNzEuMTFjLTAuOTQsMC0xLjYyLTAuMTYtMi4wMy0wLjQ5Yy0wLjQxLTAuMzItMC42Mi0wLjgzLTAuNjItMS41M2MwLTAuMzEsMC4wNi0wLjc1LDAuMTctMS4zMQoJCWwyLjE4LTEwLjM0YzAuMjUtMS4xNCwwLjY1LTEuOTgsMS4yMy0yLjUyYzAuNTctMC41NCwxLjQ2LTAuODEsMi42Ny0wLjgxaDExLjk5bC0wLjg3LDQuMTNoLTkuNTdjLTAuMzgsMC0wLjY0LDAuMDYtMC43NywwLjE3CgkJYy0wLjEzLDAuMTEtMC4yNSwwLjM2LTAuMzQsMC43NGwtMS40NCw2Ljc4Yy0wLjAyLDAuMDktMC4wNCwwLjE3LTAuMDUsMC4yNGMtMC4wMSwwLjA3LTAuMDIsMC4xMy0wLjAyLDAuMgoJCWMwLDAuMzQsMC4yNiwwLjUsMC43NywwLjVoOS41N2wtMC44Nyw0LjIzSDM2Ni45NnoiLz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0zOTUuNzQsNzEuMTFsMi41Mi0xMS45OWMwLjA0LTAuMjIsMC4wNy0wLjM2LDAuMDctMC40YzAtMC4zNi0wLjI4LTAuNTQtMC44NC0wLjU0aC03LjAyCgkJYy0wLjM0LDAtMC41OCwwLjA2LTAuNzQsMC4xOGMtMC4xNiwwLjEyLTAuMjgsMC4zOC0wLjM3LDAuNzZsLTIuNTIsMTEuOTloLTQuN2w1LjEtMjQuMTFoNC43bC0xLjkxLDguOTcKCQljMC40NS0wLjY1LDAuOTMtMS4xMiwxLjQ2LTEuNDFjMC41My0wLjI5LDEuMTUtMC40NCwxLjg2LTAuNDRoNy40NmMwLjkyLDAsMS41OCwwLjE2LDIsMC40N2MwLjQxLDAuMzEsMC42MiwwLjg0LDAuNjIsMS41OAoJCWMwLDAuNDMtMC4wNSwwLjg1LTAuMTMsMS4yOGwtMi44OSwxMy42N0gzOTUuNzR6Ii8+Cgk8cGF0aCBjbGFzcz0ic3QxIiBkPSJNNDAzLjk0LDcxLjExbDAuODEtMy45aDExLjY1YzAuMzYsMCwwLjYtMC4wNiwwLjcyLTAuMTdjMC4xMi0wLjExLDAuMjItMC4zMiwwLjI5LTAuNjRsMC4zNy0xLjY4CgkJYzAuMDItMC4wNywwLjAzLTAuMTYsMC4wMy0wLjI3YzAtMC4yOS0wLjIyLTAuNDQtMC42Ny0wLjQ0aC05LjFjLTAuNzYsMC0xLjMyLTAuMTUtMS42Ni0wLjQ1Yy0wLjM1LTAuMy0wLjUyLTAuNzEtMC41Mi0xLjIzCgkJYzAtMC4yMiwwLjAzLTAuNDcsMC4xLTAuNzRsMC45NC00LjUzYzAuMi0xLjAxLDAuNTgtMS43NSwxLjE0LTIuMjNjMC41Ni0wLjQ4LDEuNDMtMC43MiwyLjYyLTAuNzJoMTQuMDRsLTAuODEsMy43OUg0MTIuMwoJCWMtMC4zNiwwLTAuNjIsMC4wNy0wLjc3LDAuMmMtMC4xNiwwLjEzLTAuMjcsMC4zNy0wLjM0LDAuNzFsLTAuMywxLjQxYy0wLjAyLDAuMDctMC4wMywwLjE3LTAuMDMsMC4zYzAsMC4zNiwwLjI0LDAuNTQsMC43MSwwLjU0CgkJaDkuMmMwLjc4LDAsMS4zNSwwLjE2LDEuNywwLjQ3YzAuMzUsMC4zMSwwLjUyLDAuNzMsMC41MiwxLjI0YzAsMC4xMS0wLjAxLDAuMjItMC4wMiwwLjM0Yy0wLjAxLDAuMTEtMC4wMywwLjIyLTAuMDUsMC4zNAoJCWwtMS4wMSw0LjdjLTAuMjIsMS4wMS0wLjYyLDEuNzUtMS4xOCwyLjIzYy0wLjU2LDAuNDgtMS40MywwLjcyLTIuNjIsMC43Mkg0MDMuOTR6Ii8+CjwvZz4KPGc+Cgk8cGF0aCBjbGFzcz0ic3QxIiBkPSJNMjQwLjQxLDE1Ni44M2wxMC41OC00OS44N2wxNS44MiwwbC0yLjQyLDExLjA4bDI1LjA5LDBsLTIuMzIsMTAuODhsLTI1LjA5LDBsLTMuMDIsMTQuMzFsMzQuNzYsMGwtMi44MiwxMy42CgkJTDI0MC40MSwxNTYuODN6IE0yNTIsMTAxLjkybDIuODItMTMuM2w1MC41OCwwbC0yLjgyLDEzLjNMMjUyLDEwMS45MnoiLz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0zNTEuMjMsMTU2LjgzbC00NS43NCwwbDE0LjQxLTY4LjIxbDE1LjMxLDBsLTExLjQ5LDU0LjRsMzAuNDMsMEwzNTEuMjMsMTU2LjgzeiIvPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTM2My42MiwxNTYuODNsMTQuNDEtNjguMjFsMTUuMzEsMGwtMTQuNDEsNjguMjFIMzYzLjYyeiIvPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTQyMi43NiwxNTYuODNsLTE1LjMxLDBsMTEuNTktNTQuODFsLTE2LjUyLDBsMi44Mi0xMy40bDQ4LjQ2LDBsLTIuODIsMTMuNGwtMTYuNjIsMEw0MjIuNzYsMTU2LjgzeiIvPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTQ1MC42NywxNTYuODNsMTAuNTgtNDkuODdsMTUuODIsMGwtMi40MiwxMS4wOGwyNS4wOSwwbC0yLjMyLDEwLjg4aC0yNS4wOWwtMy4wMiwxNC4zMWwzNC43NiwwbC0yLjgyLDEzLjYKCQlMNDUwLjY3LDE1Ni44M3ogTTQ2Mi4yNSwxMDEuOTJsMi44Mi0xMy4zbDUwLjU4LDBsLTIuODIsMTMuM0w0NjIuMjUsMTAxLjkyeiIvPgo8L2c+CjxnPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTI0OC4zMSwxOTQuMTNsLTEuOTEsOS4wM2gtNS4yN2wzLjUzLTE2LjU5aDUuMjdsLTAuODEsMy43Nmg4LjU2bC0wLjgxLDMuNzlIMjQ4LjMxeiBNMjQ0Ljk4LDE4NC44OQoJCWwwLjk0LTQuNDdoMTYuODJsLTAuOTQsNC40N0gyNDQuOTh6Ii8+Cgk8cGF0aCBjbGFzcz0ic3QxIiBkPSJNMjYyLjg1LDIwMy4xNmMtMC44NSwwLTEuNDctMC4xNi0xLjg1LTAuNDljLTAuMzgtMC4zMi0wLjU3LTAuODEtMC41Ny0xLjQ2YzAtMC4zMSwwLjA2LTAuNzMsMC4xNy0xLjI0CgkJbDAuODQtNC4wM2MwLjEzLTAuNjMsMC4yOS0xLjE1LDAuNDctMS41OGMwLjE4LTAuNDMsMC40LTAuNzYsMC42Ny0xLjAxYzAuMjctMC4yNSwwLjU5LTAuNDIsMC45Ny0wLjUyCgkJYzAuMzgtMC4xLDAuODQtMC4xNSwxLjM4LTAuMTVoOC42M2wtMC42LDIuODloLTYuMThjLTAuMzEsMC0wLjU0LDAuMDYtMC42NywwLjE3Yy0wLjEzLDAuMTEtMC4yNCwwLjM1LTAuMywwLjcxbC0wLjM3LDEuNzgKCQljLTAuMDIsMC4xMS0wLjA0LDAuMi0wLjA1LDAuMjdjLTAuMDEsMC4wNy0wLjAyLDAuMTMtMC4wMiwwLjJjMCwwLjI5LDAuMjEsMC40NCwwLjY0LDAuNDRoNy44NmwxLjc4LTguMzMKCQljMC4wMi0wLjA5LDAuMDMtMC4yMSwwLjAzLTAuMzdjMC0wLjE4LTAuMDYtMC4zMi0wLjE3LTAuNDJjLTAuMTEtMC4xLTAuMzItMC4xNS0wLjY0LTAuMTVoLTExLjUybDAuNzctMy42OWgxMy45CgkJYzAuOTgsMCwxLjY4LDAuMTYsMi4wOCwwLjQ5YzAuNCwwLjMyLDAuNiwwLjgzLDAuNiwxLjUzYzAsMC4zMS0wLjA2LDAuNzUtMC4xNywxLjMxbC0yLjg5LDEzLjY3SDI2Mi44NXoiLz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0yODEuMTIsMjAzLjE2bDAuODEtMy45aDExLjY1YzAuMzYsMCwwLjYtMC4wNiwwLjcyLTAuMTdjMC4xMi0wLjExLDAuMjItMC4zMiwwLjI5LTAuNjRsMC4zNy0xLjY4CgkJYzAuMDItMC4wNywwLjAzLTAuMTYsMC4wMy0wLjI3YzAtMC4yOS0wLjIyLTAuNDQtMC42Ny0wLjQ0aC05LjFjLTAuNzYsMC0xLjMyLTAuMTUtMS42Ni0wLjQ1Yy0wLjM1LTAuMy0wLjUyLTAuNzEtMC41Mi0xLjIzCgkJYzAtMC4yMiwwLjAzLTAuNDcsMC4xLTAuNzRsMC45NC00LjUzYzAuMi0xLjAxLDAuNTgtMS43NSwxLjE0LTIuMjNjMC41Ni0wLjQ4LDEuNDMtMC43MiwyLjYyLTAuNzJoMTQuMDRsLTAuODEsMy43OWgtMTEuNTkKCQljLTAuMzYsMC0wLjYyLDAuMDctMC43NywwLjJjLTAuMTYsMC4xMy0wLjI3LDAuMzctMC4zNCwwLjcxbC0wLjMsMS40MWMtMC4wMiwwLjA3LTAuMDMsMC4xNy0wLjAzLDAuM2MwLDAuMzYsMC4yNCwwLjU0LDAuNzEsMC41NAoJCWg5LjJjMC43OCwwLDEuMzUsMC4xNiwxLjcsMC40N2MwLjM1LDAuMzEsMC41MiwwLjczLDAuNTIsMS4yNGMwLDAuMTEtMC4wMSwwLjIyLTAuMDIsMC4zNGMtMC4wMSwwLjExLTAuMDMsMC4yMi0wLjA1LDAuMzQKCQlsLTEuMDEsNC43Yy0wLjIyLDEuMDEtMC42MiwxLjc1LTEuMTgsMi4yM2MtMC41NiwwLjQ4LTEuNDMsMC43Mi0yLjYyLDAuNzJIMjgxLjEyeiIvPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTMwNS4xMywyMDMuMTZjLTAuOTQsMC0xLjYyLTAuMTYtMi4wMy0wLjQ5Yy0wLjQxLTAuMzItMC42Mi0wLjgzLTAuNjItMS41M2MwLTAuMzEsMC4wNi0wLjc1LDAuMTctMS4zMQoJCWwzLjktMTguNGg0LjdsLTEuMDEsNC43NGg0LjFsLTAuNzcsMy42OWgtNC4xbC0xLjg1LDguN2MtMC4wNSwwLjIyLTAuMDcsMC4zNy0wLjA3LDAuNDRjMCwwLjMxLDAuMjUsMC40NywwLjc0LDAuNDdoMy4wOQoJCWwtMC43NywzLjY5SDMwNS4xM3oiLz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0zMTkuODQsMjAzLjE2bDAuODQtNC4wM2g1LjY0YzAuMzQsMCwwLjU4LTAuMDYsMC43Mi0wLjE4YzAuMTUtMC4xMiwwLjI2LTAuMzcsMC4zNS0wLjc2bDEuNDgtNi44OAoJCWMwLjAyLTAuMTEsMC4wMy0wLjI2LDAuMDMtMC40NGMwLTAuMi0wLjA1LTAuMzQtMC4xNS0wLjQyYy0wLjEtMC4wOC0wLjI5LTAuMTItMC41NS0wLjEyaC03LjMybC00LjI2LDE5Ljk1aC00LjdsNS4xNC0yNC4xMWgxNC4zNwoJCWMwLjk4LDAsMS42OCwwLjE3LDIuMDgsMC41czAuNiwwLjg1LDAuNiwxLjU0YzAsMC40My0wLjA1LDAuODUtMC4xMywxLjI4bC0yLjE4LDEwLjM0Yy0wLjI1LDEuMTYtMC43LDIuMDEtMS4zNiwyLjU0CgkJYy0wLjY2LDAuNTMtMS41MywwLjc5LTIuNiwwLjc5SDMxOS44NHoiLz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0zMzQuNTUsMjAzLjE2bDMuNTktMTYuOTloNC43bC0zLjU5LDE2Ljk5SDMzNC41NXogTTMzOC41OCwxODQuMTVsMS4wNy01LjFoNC43NGwtMS4wNyw1LjFIMzM4LjU4eiIvPgoJPHBhdGggY2xhc3M9InN0MSIgZD0iTTM0Ni4wNywyMDMuMTZjLTAuOTQsMC0xLjYyLTAuMTYtMi4wMy0wLjQ5Yy0wLjQxLTAuMzItMC42Mi0wLjgzLTAuNjItMS41M2MwLTAuMzEsMC4wNi0wLjc1LDAuMTctMS4zMQoJCWwzLjktMTguNGg0LjdsLTEuMDEsNC43NGg0LjFsLTAuNzcsMy42OWgtNC4xbC0xLjg1LDguN2MtMC4wNSwwLjIyLTAuMDcsMC4zNy0wLjA3LDAuNDRjMCwwLjMxLDAuMjUsMC40NywwLjc0LDAuNDdoMy4wOQoJCWwtMC43NywzLjY5SDM0Ni4wN3oiLz4KCTxwYXRoIGNsYXNzPSJzdDEiIGQ9Ik0zNTcuNDgsMjAzLjE2Yy0wLjk0LDAtMS42Mi0wLjE2LTIuMDMtMC40OWMtMC40MS0wLjMyLTAuNjItMC44My0wLjYyLTEuNTNjMC0wLjMxLDAuMDYtMC43NSwwLjE3LTEuMzEKCQlsMi4xOC0xMC4zNGMwLjI1LTEuMTQsMC42NS0xLjk4LDEuMjMtMi41MmMwLjU3LTAuNTQsMS40Ni0wLjgxLDIuNjctMC44MWgxMS45OWwtMC44Nyw0LjEzaC05LjU3Yy0wLjM4LDAtMC42NCwwLjA2LTAuNzcsMC4xNwoJCWMtMC4xMywwLjExLTAuMjUsMC4zNi0wLjM0LDAuNzRsLTEuNDQsNi43OGMtMC4wMiwwLjA5LTAuMDQsMC4xNy0wLjA1LDAuMjRjLTAuMDEsMC4wNy0wLjAyLDAuMTMtMC4wMiwwLjIKCQljMCwwLjM0LDAuMjYsMC41LDAuNzcsMC41aDkuNTdsLTAuODcsNC4yM0gzNTcuNDh6Ii8+Cgk8cGF0aCBjbGFzcz0ic3QxIiBkPSJNMzg2LjI2LDIwMy4xNmwyLjUyLTExLjk5YzAuMDQtMC4yMiwwLjA3LTAuMzYsMC4wNy0wLjRjMC0wLjM2LTAuMjgtMC41NC0wLjg0LTAuNTRoLTcuMDIKCQljLTAuMzQsMC0wLjU4LDAuMDYtMC43NCwwLjE4Yy0wLjE2LDAuMTItMC4yOCwwLjM4LTAuMzcsMC43NmwtMi41MiwxMS45OWgtNC43bDUuMS0yNC4xMWg0LjdsLTEuOTEsOC45NwoJCWMwLjQ1LTAuNjUsMC45My0xLjEyLDEuNDYtMS40MWMwLjUzLTAuMjksMS4xNS0wLjQ0LDEuODYtMC40NGg3LjQ2YzAuOTIsMCwxLjU4LDAuMTYsMiwwLjQ3YzAuNDEsMC4zMSwwLjYyLDAuODQsMC42MiwxLjU4CgkJYzAsMC40My0wLjA1LDAuODUtMC4xMywxLjI4bC0yLjg5LDEzLjY3SDM4Ni4yNnoiLz4KPC9nPgo8cG9seWdvbiBjbGFzcz0ic3QxIiBwb2ludHM9Ijk3LjA1LDIwMy4xNiAxNzQuOTIsMTI1LjM1IDE3NC45MiwxMDUuNzEgNzYuNDgsMTA1LjcxIDc2LjQ4LDEyNS4zNSAxMzEuMjcsMTI1LjM1IDEwMS4yNywxNTUuMzUgCgk3Ni40OCwxNTUuMzUgNzYuNDgsMTgyLjc4ICIvPgo8cG9seWdvbiBjbGFzcz0ic3QxIiBwb2ludHM9IjQ5LjY1LDE1NS4zNSA1MC4wNCw3OC4yOCAxNzQuNDYsNzguMjggMTc0LjQ2LDQ3LjU1IDE5LjE4LDQ3LjU1IDE5LjUxLDEyNS4yOSAiLz4KPC9zdmc+Cg==';
const LOGO_IMG = `<div class="logo"><img src="${LOGO}" alt="Gina Fuchs Elite Fastpitch"></div>`;
export const SHELL = (title, inner, status = 200, extraCss = '', head = '', withLogo = true) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><title>${esc(title)}</title><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark"><style>
:root{--bg:#eef1f4;--card:#fff;--ink:#010101;--mut:#5b6672;--line:#d6dbe1;--soft:#f3f5f7}
@media (prefers-color-scheme:dark){:root{--bg:#0b0f14;--card:#141a21;--ink:#f3f5f7;--mut:#9aa6b2;--line:#2a333d;--soft:#1b222a}}
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:var(--bg);color:var(--ink);padding:20px;min-height:100vh}
.c{background:var(--card);border-radius:24px;max-width:460px;margin:0 auto;padding:24px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
.logo{display:block;background:#fff;border-radius:16px;padding:10px 14px;margin:0 auto 18px;width:max-content;max-width:100%}.logo img{display:block;height:64px;width:auto;max-width:100%}
h1{font-size:22px;margin:0 0 4px;text-align:center}p{color:var(--mut);margin:6px 0 0;line-height:1.45}.lead{text-align:center;margin-bottom:6px}
h2{font-size:12px;letter-spacing:.06em;text-transform:uppercase;color:var(--mut);margin:22px 0 2px;font-weight:800}
label{display:block;margin-top:12px;font-size:13px;font-weight:700;color:var(--mut)}label i{font-style:normal;font-weight:500}
input,select,textarea{display:block;width:100%;margin-top:5px;font:inherit;font-size:16px;color:var(--ink);background:var(--soft);border:1.5px solid var(--line);border-radius:14px;padding:13px 14px;min-height:50px;-webkit-appearance:none;appearance:none}
textarea{min-height:88px;resize:vertical}input:focus,select:focus,textarea:focus{outline:2px solid #D5FF5F;border-color:#010101}
.two{display:grid;grid-template-columns:1fr 1fr;gap:10px}
details.more{margin-top:18px}details.more>summary{display:flex;align-items:center;justify-content:center;gap:8px;list-style:none;cursor:pointer;padding:14px 16px;border:1.5px dashed currentColor;border-radius:16px;font-weight:800;font-size:16px;opacity:.85}details.more>summary::-webkit-details-marker{display:none}details.more>summary .pl{font-size:22px;line-height:1}details.more[open]>summary{margin-bottom:6px}.chips{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px}.chips label:last-child:nth-child(odd){grid-column:1/-1}.chips label{margin:0;cursor:pointer;position:relative}.chips input{position:absolute;opacity:0;width:1px;height:1px;min-height:0;margin:0}.chips span{display:flex;align-items:center;justify-content:center;text-align:center;height:100%;padding:11px 10px;border:1.5px solid var(--line);border-radius:999px;background:var(--soft);color:var(--ink);font-size:15px}.chips input:checked+span{background:#010101;border-color:#010101;color:#D5FF5F}.chips input:focus-visible+span{outline:2px solid #D5FF5F}@media (prefers-color-scheme:dark){.chips input:checked+span{background:#D5FF5F;border-color:#D5FF5F;color:#010101}}
.back{display:inline-block;margin:0 0 12px;font-size:14px;font-weight:700;color:var(--mut);text-decoration:none}a.btn{display:flex;align-items:center;justify-content:center;margin-top:22px;height:54px;border-radius:16px;background:#010101;color:#D5FF5F;font-weight:800;text-decoration:none}@media (prefers-color-scheme:dark){a.btn{background:#D5FF5F;color:#010101}}
button{margin-top:22px;width:100%;height:54px;border:0;border-radius:16px;background:#010101;color:#D5FF5F;font-size:16px;font-weight:800;cursor:pointer}button:disabled{opacity:.6}
@media (prefers-color-scheme:dark){button{background:#D5FF5F;color:#010101}}
#err{display:none;margin-top:14px;background:#fee2e2;color:#b91c1c;border-radius:12px;padding:10px 12px;font-size:14px;font-weight:700}
.n{margin-top:12px;font-size:12.5px;color:var(--mut);text-align:center}.hp{position:absolute;left:-9999px;height:0;width:0;overflow:hidden}
.ok{width:56px;height:56px;border-radius:50%;background:#D5FF5F;color:#010101;font-size:28px;font-weight:800;display:flex;align-items:center;justify-content:center;margin:6px auto 14px}
${extraCss}</style>${head}</head><body><div class="c">${withLogo ? LOGO_IMG : ''}${inner}</div></body></html>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' } });

export const note = (title, msg, status = 200, ok = false) => SHELL(title, `${ok ? '<div class="ok">✓</div>' : ''}<h1>${esc(title)}</h1><p class="lead">${esc(msg)}</p>`, status);

// The website form (/join) wears the landing page's look: dark, volt, Plus Jakarta Sans, pill buttons, Gina's hero photo.
const PUB_HEAD = '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;700;800&display=swap" rel="stylesheet">';
const PUB_CSS = `
:root{color-scheme:dark;--bg:#0B0F14;--card:#121922;--ink:#F8FAFC;--mut:#D6DFE2;--line:rgba(255,255,255,.14);--soft:#0B0F14;--volt:#D5FF5F}
body{font-family:'Plus Jakarta Sans',-apple-system,BlinkMacSystemFont,sans-serif;padding:0 0 40px;-webkit-font-smoothing:antialiased}
.c{background:none;box-shadow:none;border-radius:0;max-width:560px;padding:0 16px}
.top{position:relative;margin:0 -16px;min-height:340px;display:flex;flex-direction:column;justify-content:flex-end;padding:20px 16px 8px;isolation:isolate}
.top::before{content:"";position:absolute;inset:0;z-index:-2;background:url(${SITE}assets/images/gina-hero.jpg) 24% 30%/cover}
.top::after{content:"";position:absolute;inset:0;z-index:-1;background:radial-gradient(60% 50% at 78% 30%,rgba(213,255,95,.16),transparent 70%),linear-gradient(180deg,rgba(1,1,1,.35),rgba(1,1,1,.35) 30%,#0B0F14)}
.back{position:absolute;top:16px;left:16px;margin:0;color:var(--ink);background:rgba(1,1,1,.55);border:1.5px solid var(--line);border-radius:999px;padding:12px 18px;line-height:1}
.logo{background:none;padding:0;margin:0 auto 22px;border-radius:0}.logo img{filter:invert(1);height:56px}
.top .logo{margin:0 0 18px}.top .logo img{height:46px}
.eyebrow{color:var(--volt);font-weight:800;font-size:15px}
h1{font-size:34px;font-weight:800;letter-spacing:-.035em;line-height:1.05}.top h1{text-align:left;font-size:clamp(40px,11vw,56px);line-height:.98;margin:10px 0 0}h1 em{display:block;font-style:normal;color:var(--volt)}
.c>.logo:first-child{margin-top:48px}
.top~.lead,#f~.lead{color:var(--mut)}.top+.lead{text-align:left;font-size:17px;font-weight:500;margin:14px 0 0}
h2{color:var(--volt);font-size:15px;letter-spacing:0;text-transform:none;margin:34px 0 4px}
label{color:var(--mut)}
input,select,textarea{border-radius:16px}input::placeholder{color:#8696a6}
input:focus,select:focus,textarea:focus{outline:3px solid var(--volt);border-color:var(--volt)}
.chips span{background:var(--card);font-weight:700}.chips input:checked+span{background:var(--volt);border-color:var(--volt);color:#010101}
details.more>summary{border-radius:999px}
button,a.btn{background:var(--volt);color:#010101;border-radius:999px;font-family:inherit}
.ok{color:#010101}
@media (min-width:700px){.c{max-width:680px}}
/* wide screens: photo and headline on the left, the form beside them */
@media (min-width:960px){
body{padding:0}
.c:has(form){max-width:none;margin:0;padding:0;display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr)}
.side{position:sticky;top:0;align-self:start;height:100vh;height:100dvh;display:flex;flex-direction:column;justify-content:flex-end;padding:40px clamp(28px,3.5vw,64px) 56px;isolation:isolate;overflow:hidden}
.side::before{content:"";position:absolute;inset:0;z-index:-2;background:url(${SITE}assets/images/gina-hero.jpg) 22% 30%/cover}
.side::after{content:"";position:absolute;inset:0;z-index:-1;background:radial-gradient(60% 50% at 80% 25%,rgba(213,255,95,.16),transparent 70%),linear-gradient(180deg,rgba(1,1,1,.3),rgba(1,1,1,.35) 40%,rgba(1,1,1,.95))}
.top{position:static;margin:0;padding:0;min-height:0;isolation:auto}.top::before,.top::after{display:none}
.back{top:32px;left:clamp(28px,3.5vw,64px)}
.top .logo img{height:60px}.top h1{font-size:clamp(52px,5.4vw,104px)}.top+.lead{font-size:19px;max-width:40ch;margin-top:20px}
#f{width:100%;max-width:860px;margin:0 auto;padding:40px clamp(32px,4.5vw,80px) 64px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:16px;align-content:start}
#f>*{grid-column:1/-1}
#f>label,#f .two>label,#recruit>label{grid-column:auto}
#f .two,#recruit:not([hidden]){display:contents}
#f>label:has(textarea){grid-column:1/-1}
h2{font-size:18px;margin-top:40px}#f>h2:first-child{margin-top:0}
.chips{display:flex;flex-wrap:wrap;gap:10px}.chips label{flex:1 1 30%}
button{max-width:360px;justify-self:center}
}`;

// Website form only. Saved at the top of the notes so Gina sees it in the app.
const INTERESTS = [['intLessons', 'Individual training'], ['intGroup', 'Group training'], ['intCamps', 'Camps and clinics'], ['intRecruit', 'College recruiting'], ['intUnsure', "I'm not sure"]];

function formPage(link, pub = false) {
  const yr = new Date().getFullYear();
  const years = Array.from({ length: 14 }, (_, i) => yr + i);
  const hi = link.label ? `<p class="lead">For ${esc(link.label)}</p>` : '';
  const interest = `<h2>I'm interested in</h2><p style="font-size:12.5px">Choose all that apply.</p><div class="chips">${INTERESTS.map(([k, v]) => `<label><input type="checkbox" name="${k}" value="1"><span>${v}</span></label>`).join('')}</div>`;
  const top = pub ? `<div class="top"><a class="back" href="${SITE}">← Back to website</a>${LOGO_IMG}<div class="eyebrow">Gina Fuchs Elite Fastpitch</div><h1>Train with <em>Coach Gina.</em></h1></div>` : '<h1>Tell Coach Gina about your athlete</h1>';
  const res = SHELL(pub ? 'Train with Coach Gina' : 'Athlete information', `${pub ? '<aside class="side">' : ''}${top}${hi}<p class="lead">${pub ? "Tell us about your athlete and what you're looking for. Coach Gina reads every request and will be in touch." : "Fill this in once. Coach Gina reviews it and, when approved, sets up the athlete's access to the Portal."}</p>${pub ? '</aside>' : ''}
<form id="f" autocomplete="on" novalidate>
${pub ? interest : ''}
<h2>Athlete</h2>
<div class="two"><label>First name *<input name="firstName" maxlength="40" autocomplete="given-name" required></label><label>Last name *<input name="lastName" maxlength="40" autocomplete="family-name" required></label></div>
<label>Grad year *<select name="gradYear" required><option value="">Choose…</option>${years.map(y => `<option>${y}</option>`).join('')}</select></label>
<div class="two"><label>Position <i>(optional)</i><input name="position" maxlength="30" placeholder="SS, P, C…"></label><label>Bats / throws <i>(optional)</i><input name="batsThrows" maxlength="12" placeholder="R / R"></label></div>
<label>Birthday <i>(optional)</i><input name="birthday" type="date"></label>
<label>Travel team <i>(optional)</i><input name="team" maxlength="60"></label>
<h2>School</h2>
<label>Currently in <i>(optional)</i><select name="schoolLevel"><option value="">Not set</option><option value="elementary">Elementary school</option><option value="middle">Middle school</option><option value="high">High school</option><option value="college">College</option><option value="other">Other</option></select></label>
<label>School name <i>(optional)</i><input name="school" maxlength="60"></label>
<div id="recruit"><label>College recruiting <i>(optional)</i><select name="recruitStatus"><option value="">Not set</option><option value="none">Not recruiting</option><option value="exploring">Exploring</option><option value="talking">Talking with coaches</option><option value="committed">Verbally committed</option><option value="signed">Signed</option></select></label>
<div class="two"><label>Program <i>(optional)</i><input name="college" maxlength="60" placeholder="e.g. Penn State"></label><label>Also interested <i>(optional)</i><input name="collegeInterests" maxlength="80"></label></div></div>
<h2>Athlete contact</h2>
<label>Athlete email <i>(optional)</i><input name="playerEmail" type="email" inputmode="email" maxlength="120" autocomplete="email"></label>
<label>Athlete phone <i>(optional)</i><input name="playerPhone" type="tel" inputmode="tel" maxlength="20"></label>
<h2>Parent / guardian</h2>
<label>Name <i>(optional)</i><input name="parentName" maxlength="80" autocomplete="name"></label>
<label>Email *<input name="parentEmail" type="email" inputmode="email" maxlength="120" required></label>
<label>Phone <i>(optional)</i><input name="parentPhone" type="tel" inputmode="tel" maxlength="20" autocomplete="tel"></label>
<details class="more"><summary><span class="pl">+</span> Add another parent / guardian</summary>
<label>Name <i>(optional)</i><input name="parent2Name" maxlength="80"></label>
<label>Email <i>(optional)</i><input name="parent2Email" type="email" inputmode="email" maxlength="120"></label>
<label>Phone <i>(optional)</i><input name="parent2Phone" type="tel" inputmode="tel" maxlength="20"></label>
${pub ? '' : `<p style="font-size:12.5px">Parents have full access to their athlete's Portal. Each parent signs in with their own email.</p>`}</details>
<p style="font-size:12.5px">${pub ? 'A parent or athlete email is needed so Coach Gina can reply.' : 'The Portal signs people in by email, so we need an email for the athlete or a parent.'}</p>
${pub ? '' : `<h2>Emergency info</h2>
<label>Emergency contact <i>(optional)</i><input name="emergencyContact" maxlength="80" placeholder="Name and phone"></label>
<label>Medical conditions / allergies <i>(optional)</i><input name="medicalNotes" maxlength="200"></label>
`}<h2>Anything else?</h2>
<label>${pub ? 'Goals or questions' : 'Goals, injuries or questions'} <i>(optional)</i><textarea name="notes" maxlength="600"></textarea></label>
<div class="hp" aria-hidden="true"><label>Website<input name="website" tabindex="-1" autocomplete="off"></label></div>
<div id="err" role="alert"></div>
<button type="submit" id="go">Send to Coach Gina</button>
<div class="n">${pub ? 'We use what you send only to answer your request and set up training. <a href="https://www.gfuchselite.com/privacy.html" target="_blank" rel="noopener" style="color:inherit">Privacy Policy</a>' : 'This link works once. After you send, it stops working.'}</div></form>
<script>(function(){var f=document.getElementById('f'),rc=document.getElementById('recruit'),sl=f.elements.schoolLevel;function rcSync(){rc.hidden=sl.value==='college';}sl.addEventListener('change',rcSync);rcSync();
var un=f.elements.intUnsure;if(un)f.addEventListener('change',function(ev){var t=ev.target;if(!t.checked||t.name.slice(0,3)!=='int')return;f.querySelectorAll('.chips input').forEach(function(i){if(t===un?i!==un:i===un)i.checked=false;});});var e=document.getElementById('err'),b=document.getElementById('go');
function show(m){e.textContent=m;e.style.display=m?'block':'none';}
f.addEventListener('submit',async function(ev){ev.preventDefault();show('');var d={};new FormData(f).forEach(function(v,k){d[k]=String(v).trim();});
if(!d.firstName||!d.lastName||!d.gradYear){show('Please fill in the athlete\\'s name and grad year.');return;}
var em=/^[^\\s@<>,;]+@[^\\s@<>,;]+\\.[^\\s@<>,;]+$/;if(d.parent2Email&&!em.test(d.parent2Email)){show('That second parent email does not look right.');return;}if(!em.test(d.parentEmail||'')&&!em.test(d.playerEmail||'')){show('Add a parent or athlete email.');return;}
b.disabled=true;b.textContent='Sending…';
try{var r=await fetch(location.pathname,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(d)});var o=await r.json().catch(function(){return{};});
if(o.ok){var c=document.querySelector('.c');c.innerHTML=${JSON.stringify(LOGO_IMG+'<div class="ok">✓</div><h1>Thank you!</h1><p class="lead">Coach Gina has your information. She will be in touch once she has reviewed it.'+(pub?'':' You can close this page.')+'</p>'+(pub?'<p class="lead" id="sent" hidden>We emailed you what happens next. Check your spam folder if you do not see it.</p><a class="btn" href="'+SITE+'">Back to the website</a>':''))};var s=document.getElementById('sent');if(s&&o.sent)s.hidden=false;window.scrollTo(0,0);return;}
b.disabled=false;b.textContent='Send to Coach Gina';
show(o.error==='used'?'This link was already used.':o.error==='expired'?'This link has expired. Ask Coach Gina for a new one.':o.error==='slow'?'Too many tries. Please wait a while and try again.':o.error==='invalid'?(o.message||'Please check the form.'):'Something went wrong. Please try again.');
}catch(x){b.disabled=false;b.textContent='Send to Coach Gina';show('Could not reach the server. Check your connection and try again.');}});})();</script>`, 200, pub ? PUB_CSS : '', pub ? PUB_HEAD : '', !pub);
  return res;
}

async function linkState(env, token) {
  const link = await getJSON(env, `intake/links/${token}.json`);
  if (!link || link.revoked) return { err: 'gone' };
  if (await env.STATE.head(`intake/used/${token}`)) return { err: 'used' };
  if (Date.now() > Number(link.expires || 0)) return { err: 'expired' };
  return { link };
}

function clean(b) {
  const d = {
    firstName: clip(b.firstName, 40), lastName: clip(b.lastName, 40), gradYear: Math.round(Number(b.gradYear)),
    position: clip(b.position, 30), batsThrows: clip(b.batsThrows, 12), team: clip(b.team, 60), school: clip(b.school, 60),
    height: clip(b.height, 12), birthday: /^\d{4}-\d{2}-\d{2}$/.test(String(b.birthday || '')) ? String(b.birthday) : '',
    schoolLevel: ['elementary', 'middle', 'high', 'college', 'other'].includes(b.schoolLevel) ? b.schoolLevel : '',
    recruitStatus: ['none', 'exploring', 'talking', 'committed', 'signed'].includes(b.recruitStatus) ? b.recruitStatus : '',
    college: clip(b.college, 60), collegeInterests: clip(b.collegeInterests, 80),
    emergencyContact: clip(b.emergencyContact, 80), medicalNotes: clip(b.medicalNotes, 200),
    playerEmail: clip(b.playerEmail, 120).toLowerCase(), playerPhone: clip(b.playerPhone, 20).replace(/[^0-9+()\-.\s]/g, ''),
    parentName: clip(b.parentName, 80), parentEmail: clip(b.parentEmail, 120).toLowerCase(), parentPhone: clip(b.parentPhone, 20).replace(/[^0-9+()\-.\s]/g, ''),
    parent2Name: clip(b.parent2Name, 80), parent2Email: clip(b.parent2Email, 120).toLowerCase(), parent2Phone: clip(b.parent2Phone, 20).replace(/[^0-9+()\-.\s]/g, ''),
    notes: clip(b.notes, 600)
  };
  const yr = new Date().getFullYear();
  if (!d.firstName || !d.lastName) return { error: 'Please fill in the athlete\'s name.' };
  if (!(d.gradYear >= yr - 1 && d.gradYear <= yr + 15)) return { error: 'Pick a grad year from the list.' };
  if (d.playerEmail && !EMAIL_RE.test(d.playerEmail)) return { error: 'That athlete email does not look right.' };
  if (d.parentEmail && !EMAIL_RE.test(d.parentEmail)) return { error: 'That parent email does not look right.' };
  if (d.parent2Email && !EMAIL_RE.test(d.parent2Email)) return { error: 'That second parent email does not look right.' };
  if (!d.playerEmail && !d.parentEmail) return { error: 'Add a parent or athlete email.' };
  return { d };
}

// Saves a request for Gina to review and emails her the alert.
async function store(env, d, label) {
  const id = randTok().slice(0, 20);
  await putJSON(env, `intake/subs/${id}.json`, { id, at: Date.now(), status: 'pending', label, data: d });
  try {
    const data = await getJSON(env, ROW);
    const to = data && coachEmail(env, data);
    if (to && !(data.cal && data.cal.coachEmailAlerts === false)) {
      const rk = renderKind(data, 'intake_alert', { athlete: `${d.firstName} ${d.lastName[0]}.`, gradYear: d.gradYear });
      const title = rk.title, body = rk.body, cta = { label: rk.button, url: APP(env) }, opts = { footer: COACH_FOOTER, preheader: body };
      await sendEmail(env, data, { to: [to], subject: title, html: layout(title, para(body), cta, opts), text: plainText(title, body, cta, opts), key: `intake-${id}`, type: 'booking' });
    }
  } catch (_) {}
  return id;
}

// Website form only: tells the family it arrived and what happens next. Nothing they typed goes into the email, and one
// address gets at most one a day, so the form can't be used to send someone else messages.
async function confirmFamily(env, d, id) {
  try {
    const to = d.parentEmail || d.playerEmail;
    const key = `intake/rl/confirm-${(await sha(to)).slice(0, 24)}-${new Date().toISOString().slice(0, 10)}`;
    if (await env.STATE.head(key)) return false;
    const data = await getJSON(env, ROW);
    if (!data) return false;
    const rk = renderKind(data, 'intake_confirm', {});
    const cta = { label: rk.button, url: SITE }, pre = rk.body.split('\n')[0];
    const opts = { footer: 'You got this because this address was entered in the training request form on gfuchselite.com.', preheader: pre };
    const r = await sendEmail(env, data, { to: [to], subject: rk.title, html: layout(rk.title, para(rk.body), cta, opts), text: plainText(rk.title, rk.body, cta, opts), key: `intake-confirm-${id}`, type: 'booking' });
    if (r.ok) await putJSON(env, key, { at: Date.now() });
    return r.ok;
  } catch (_) { return false; }
}

// Reads and checks a submitted form. Returns { done: Response } when there is nothing to store.
async function readForm(req) {
  let b; try { const t = await req.text(); if (t.length > 8000) throw 0; b = JSON.parse(t); } catch (_) { return { done: Response.json({ ok: false, error: 'invalid', message: 'Please check the form.' }, { status: 400 }) }; }
  if (!b || typeof b !== 'object') return { done: Response.json({ ok: false, error: 'invalid' }, { status: 400 }) };
  if (b.website) return { done: Response.json({ ok: true }) };   // honeypot: pretend success, store nothing
  const c = clean(b);
  if (c.error) return { done: Response.json({ ok: false, error: 'invalid', message: c.error }, { status: 400 }) };
  return { d: c.d, b };
}

async function submit(env, req, token) {
  if (await limited(env, req, 'sub', 8)) return Response.json({ ok: false, error: 'slow' }, { status: 429 });
  const st = await linkState(env, token);
  if (st.err) return Response.json({ ok: false, error: st.err === 'gone' ? 'expired' : st.err }, { status: 410 });
  const c = await readForm(req);
  if (c.done) return c.done;
  // single use: only the first writer of intake/used/<token> wins
  const claimed = await env.STATE.put(`intake/used/${token}`, JSON.stringify({ at: Date.now() }), { onlyIf: { etagDoesNotMatch: '*' } });
  if (!claimed) return Response.json({ ok: false, error: 'used' }, { status: 409 });
  await store(env, c.d, st.link.label || '');
  return Response.json({ ok: true });
}

const JOIN_PER_DAY = 40;   // stops a flood from filling Gina's roster and inbox

// Public: /join
export async function intakeJoin(env, req) {
  if (req.method === 'POST') {
    if (await limited(env, req, 'join', 5)) return Response.json({ ok: false, error: 'slow' }, { status: 429 });
    const c = await readForm(req);
    if (c.done) return c.done;
    c.d.emergencyContact = c.d.medicalNotes = '';   // not collected on the public form
    const wants = INTERESTS.filter(([k]) => c.b[k]).map(([, v]) => v);
    if (wants.length) c.d.notes = clip(`Interested in: ${wants.join(', ')}. ${c.d.notes}`, 600);
    const key = `intake/rl/join-day-${new Date().toISOString().slice(0, 10)}`;
    const n = Number((await getJSON(env, key) || {}).n || 0);
    if (n >= JOIN_PER_DAY) return Response.json({ ok: false, error: 'slow' }, { status: 429 });
    await putJSON(env, key, { n: n + 1 });
    const id = await store(env, c.d, 'Website');
    const sent = await confirmFamily(env, c.d, id);
    return Response.json({ ok: true, sent });
  }
  if (req.method !== 'GET') return note('Not allowed', '', 405);
  if (await limited(env, req, 'view', 60)) return note('Slow down', 'Please wait a while and try again.', 429);
  return formPage({}, true);
}

// Public: /intake/<token>
export async function intakePublic(env, req, token) {
  if (!TOK.test(token)) return note('Link not found', 'Check the link Coach Gina sent you.', 404);
  if (req.method === 'POST') return submit(env, req, token);
  if (req.method !== 'GET') return note('Not allowed', '', 405);
  if (await limited(env, req, 'view', 60)) return note('Slow down', 'Please wait a while and try again.', 429);
  const st = await linkState(env, token);
  if (st.err === 'used') return note('Already sent', 'This link was already used, so it no longer works. If you need to change something, contact Coach Gina.', 410);
  if (st.err === 'expired') return note('Link expired', 'This link has expired. Ask Coach Gina for a new one.', 410);
  if (st.err) return note('Link not found', 'Check the link Coach Gina sent you, or ask her for a new one.', 404);
  return formPage(st.link);
}

// Staff only: /intake-admin/create (POST {label}), /pending (GET), /<id>/resolve (POST {status}), /revoke (POST {token})
export async function intakeAdmin(env, req, parts, h, isAdmin) {
  const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...h, 'Content-Type': 'application/json' } });
  if (!isAdmin && !(await staffFromReq(env, req))) return J({ error: 'sign in required', signin: 1 }, 401);
  const op = parts[1];
  if (op === 'create' && req.method === 'POST') {
    let b = {}; try { b = JSON.parse(await req.text()) || {}; } catch (_) {}
    const token = randTok(), now = Date.now();
    const expires = now + days(env) * 86400000;
    await putJSON(env, `intake/links/${token}.json`, { token, created: now, expires, label: clip(b.label, 60) });
    return J({ ok: true, token, expires, url: `${new URL(req.url).origin}/intake/${token}` });
  }
  if (op === 'pending' && req.method === 'GET') {
    const l = await env.STATE.list({ prefix: 'intake/subs/', limit: 200 });
    const out = [];
    for (const o of l.objects) { const s = await getJSON(env, o.key); if (s && s.status === 'pending') out.push(s); }
    out.sort((a, b) => b.at - a.at);
    return J({ ok: true, items: out });
  }
  if (SUB_ID.test(op || '') && parts[2] === 'resolve' && req.method === 'POST') {
    // The app has already created (or skipped) the athlete; the request and its personal details are deleted here.
    await env.STATE.delete(`intake/subs/${op}.json`);
    return J({ ok: true });
  }
  return J({ error: 'not found' }, 404);
}
