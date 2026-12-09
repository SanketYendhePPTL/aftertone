import { createAuthRouter } from './auth/router.mjs';
import { hasJsonBody, readJson } from './request-body.mjs';

const emptyLibrary = { liked: [], playlists: [] };
const responseHeaders = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
};
const libraryByteLimit = 80 * 1024;
const pagePolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' https://*.mzstatic.com https://marketing.services.apple https://*.audius.co https://*.audiusindex.org https://*.open-audio-validator.com https://*.monophonic.digital https://*.figment.io https://*.altego.net https://*.theblueprint.xyz https://*.staked.cloud https://*.rickyrombo.com data: blob:",
  "frame-src 'none'",
  "media-src 'self' blob: https:",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join('; ');

function json(data, status = 200) {
  return Response.json(data, { status, headers: responseHeaders });
}

function secureResponse(response, secure) {
  const headers = new Headers(response.headers);
  const policy = headers.get('content-security-policy');
  headers.set('content-security-policy', [policy, "frame-ancestors 'none'"].filter(Boolean).join('; '));
  headers.set('x-frame-options', 'DENY');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('permissions-policy', 'camera=(), geolocation=(), microphone=(), payment=(), usb=()');
  if (!headers.has('referrer-policy')) headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  if (!headers.has('cache-control')) headers.set('cache-control', responseHeaders['cache-control']);
  if (secure) headers.set('strict-transport-security', 'max-age=31536000');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

const identifier = value => typeof value === 'string' && value.length >= 1 && value.length <= 160 && /^[\w-]+$/.test(value);
const trackIds = value => Array.isArray(value) && value.length <= 250 && value.every(identifier);

function validatedLibrary(value) {
  if (!value || !trackIds(value.liked) || !Array.isArray(value.playlists) || value.playlists.length > 50) return null;
  const playlists = [];
  const seen = new Set();
  for (const entry of value.playlists) {
    const { id, name, trackIds: ids } = entry ?? {};
    if (!identifier(id) || seen.has(id) || typeof name !== 'string' || !name.trim() || name.length > 100 || !trackIds(ids)) return null;
    seen.add(id);
    playlists.push({ id, name: name.trim(), trackIds: [...new Set(ids)] });
  }
  return { liked: [...new Set(value.liked)], playlists };
}

async function listenerLibrary(request, env, user, trustedOrigin) {
  if (!env.DB) return json({ error: 'Library sync is unavailable.' }, 503);
  if (request.method === 'GET') {
    const saved = await env.DB.prepare('SELECT library_json FROM listener_library WHERE listener_id = ?').bind(user.id).first();
    return json(saved ? JSON.parse(saved.library_json) : emptyLibrary);
  }
  if (request.method !== 'PUT') return new Response(null, { status: 405, headers: { ...responseHeaders, allow: 'GET, PUT' } });
  const origin = request.headers.get('origin');
  if (origin !== trustedOrigin) return json({ error: 'Invalid request origin.' }, 403);
  if (!hasJsonBody(request)) return json({ error: 'Expected JSON.' }, 415);
  const library = validatedLibrary(await readJson(request, libraryByteLimit));
  if (!library) return json({ error: 'Invalid library or library limit reached.' }, 400);
  await env.DB.prepare(`INSERT INTO listener_library (listener_id, library_json) VALUES (?, ?)
    ON CONFLICT(listener_id) DO UPDATE SET library_json = excluded.library_json`).bind(user.id, JSON.stringify(library)).run();
  return json(library);
}

function serveAsset(request, asset, decodedAssets) {
  const [type, body, binary, etag] = asset;
  const headers = { ...responseHeaders, 'content-type': type, 'content-security-policy': pagePolicy };
  if (etag) {
    headers['cache-control'] = 'private, no-cache';
    headers.etag = etag;
    const matches = request.headers.get('if-none-match')?.split(',').some(value => {
      const tag = value.trim();
      return tag === '*' || tag === etag || tag === `W/${etag}`;
    });
    if (matches) return new Response(null, { status: 304, headers });
  }
  if (!binary) return new Response(request.method === 'HEAD' ? null : body, { headers });

  let bytes = decodedAssets.get(asset);
  if (!bytes) {
    const decoded = atob(body);
    bytes = new Uint8Array(decoded.length);
    for (let index = 0; index < bytes.length; index++) bytes[index] = decoded.charCodeAt(index);
    decodedAssets.set(asset, bytes);
  }
  const size = bytes.byteLength;
  headers['accept-ranges'] = 'bytes';
  const range = request.headers.get('range');
  if (!range) {
    headers['content-length'] = String(size);
    return new Response(request.method === 'HEAD' ? null : bytes, { headers });
  }

  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, size - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
    headers['content-range'] = `bytes */${size}`;
    return new Response(null, { status: 416, headers });
  }
  headers['content-length'] = String(end - start + 1);
  headers['content-range'] = `bytes ${start}-${end}/${size}`;
  return new Response(request.method === 'HEAD' ? null : bytes.subarray(start, end + 1), { status: 206, headers });
}

export function makeSite(assets, searchCatalog, options) {
  const authenticate = createAuthRouter(assets, options);
  const decodedAssets = new WeakMap();

  async function route(request, url, env) {
    const path = url.pathname;
    const auth = await authenticate(request, env);
    if (auth.response) return auth.response;
    if (path === '/api/library') return listenerLibrary(request, env, auth.user, auth.trustedOrigin);
    if (path === '/api/catalog' || path.startsWith('/api/catalog/')) return searchCatalog(request);
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { ...responseHeaders, allow: 'GET, HEAD' } });
    }
    const asset = Object.hasOwn(assets, path) ? assets[path] : null;
    if (!asset) return new Response('Page not found', { status: 404, headers: responseHeaders });
    return serveAsset(request, asset, decodedAssets);
  }

  return {
    async fetch(request, env = {}) {
      const url = new URL(request.url);
      let response;
      try {
        response = await route(request, url, env);
      } catch (error) {
        console.error('Aftertone request failed', error?.name ?? 'Error');
        response = json({ error: 'Something went wrong. Please try again.' }, 500);
      }
      return secureResponse(response, url.protocol === 'https:');
    },
  };
}
