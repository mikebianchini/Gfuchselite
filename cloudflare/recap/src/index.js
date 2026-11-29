// GF Elite short recap links: https://recap.<account>.workers.dev/<code>
// Serves the private Session Recap page; the page itself loads the note snapshot by code.
const CODE_RE = /^[A-Za-z0-9_-]{10,64}$/;

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/+|\/+$/g, '');

    if (path === 'health') {
      return new Response(JSON.stringify({ ok: true, v: 1 }), {
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }
      });
    }
    if (!path) return Response.redirect(env.APP_URL, 302);
    if (!CODE_RE.test(path)) return new Response('Not found', { status: 404 });

    // Fetch the published page (cached at the edge for 5 minutes so updates roll out quickly).
    const page = await fetch(env.PAGE_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!page.ok) return new Response('Recap page unavailable', { status: 502 });
    const html = await page.text();
    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'Referrer-Policy': 'no-referrer'
      }
    });
  }
};
