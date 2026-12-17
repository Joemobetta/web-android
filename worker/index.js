// Cloudflare Worker: range-capable ISO proxy for the browser emulator.
// The upstream Android-x86 mirror does not send CORS headers, and v86 needs
// byte-range reads, so the Worker forwards Range and adds CORS headers.

const DEFAULT_UPSTREAM =
  'https://archive.org/download/android-x86-4.4-r1/android-x86-4.4-r1.iso';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  // v86 sends X-Accept-Encoding on every ranged read. Without it in this
  // list, the browser blocks the ISO request during the CORS preflight.
  'Access-Control-Allow-Headers': 'Range, Content-Type, X-Accept-Encoding',
  'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Length, Content-Range, Content-Type, Content-Encoding',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, service: 'web-android-iso' }), {
        headers: { 'Content-Type': 'application/json', ...CORS },
      });
    }
    if (url.pathname !== '/' && url.pathname !== '/iso' && url.pathname !== '/android-x86.iso') {
      return new Response('Not found', { status: 404, headers: CORS });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: CORS });
    }

    const headers = new Headers();
    const range = request.headers.get('Range');
    if (range) headers.set('Range', range);

    let upstream;
    try {
      upstream = await fetch(env.ISO_UPSTREAM || DEFAULT_UPSTREAM, {
        method: 'GET',
        headers,
        redirect: 'follow',
      });
    } catch (error) {
      return new Response(`ISO upstream error: ${error.message}`, { status: 502, headers: CORS });
    }

    const responseHeaders = new Headers(CORS);
    for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified']) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    responseHeaders.set('Cache-Control', 'public, max-age=86400');
    return new Response(request.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  },
};
