import assert from 'node:assert/strict';
import test from 'node:test';
import { makeSite } from '../worker.mjs';
import { localDatabase } from './local-db.mjs';
import { openAuthStore } from './store.mjs';

const origin = 'https://aftertone.test';
const tag = '"script-build-hash"';
const assets = {
  '/': ['text/html', '<main>Aftertone</main>'],
  '/account/signin': ['text/html', '<main>Sign in</main>'],
  '/app.js': ['text/javascript', 'export {};', false, tag],
  '/assets/song.mp3': ['audio/mpeg', btoa('audio-fixture'), true],
};

async function fixture(t) {
  const DB = await localDatabase(':memory:');
  t.after(() => DB.close());
  const env = {
    DB,
    AFTERTONE_ORIGIN: origin,
    AFTERTONE_ACCESS_MODE: 'verified',
    AFTERTONE_GOOGLE_CLIENT_ID: '12345-aftertone-test.apps.googleusercontent.com',
  };
  const app = makeSite(assets, () => Response.json({ tracks: [] }));
  const store = openAuthStore(DB);
  const challenge = await store.issueChallenge();
  const { token } = await store.signIn({
    ...challenge, subject: 'test-listener', email: 'listener@example.test',
  });

  const request = (path, options) => app.fetch(new Request(origin + path, options), env);
  const headers = { cookie: `__Host-aftertone-session=${token}` };
  return { request, headers, store, token };
}

test('document responses preserve Google sign-in policy and prevent framing', async t => {
  const { request, headers } = await fixture(t);
  const signin = await request('/account/signin');
  assert.equal(signin.status, 200);
  assert.match(signin.headers.get('content-security-policy'), /google\.com\/gsi\/client/);
  assert.equal(signin.headers.get('cross-origin-opener-policy'), 'same-origin-allow-popups');

  for (const response of [signin, await request('/', { headers })]) {
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(response.headers.get('strict-transport-security'), 'max-age=31536000');
  }
});

test('static revalidation requires a current session and the library stays private', async t => {
  const { request, headers, store, token } = await fixture(t);
  const asset = await request('/app.js', { headers });
  assert.equal(asset.headers.get('etag'), tag);
  assert.equal(asset.headers.get('cache-control'), 'private, no-cache');
  assert.equal(await asset.text(), 'export {};');

  const conditionalHeaders = { ...headers, 'if-none-match': `W/${tag}` };
  const fresh = await request('/app.js', { headers: conditionalHeaders });
  assert.equal(fresh.status, 304);
  assert.equal(await fresh.text(), '');
  const privateData = await request('/api/library', { headers });
  assert.equal(privateData.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await privateData.json(), { liked: [], playlists: [] });

  await store.revoke(token);
  assert.equal((await request('/app.js', { headers: conditionalHeaders })).status, 404);
  assert.equal((await request('/api/library', { headers })).status, 401);
});

test('archive audio still serves full and ranged reads on the same connection', async t => {
  const { request, headers } = await fixture(t);
  const full = await request('/assets/song.mp3', { headers });
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(await full.text(), 'audio-fixture');

  const partial = await request('/assets/song.mp3', { headers: { ...headers, range: 'bytes=6-12' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 6-12/13');
  assert.equal(await partial.text(), 'fixture');
});
