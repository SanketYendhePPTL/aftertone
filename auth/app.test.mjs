import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { makeSite } from '../worker.mjs';
import { localDatabase } from './local-db.mjs';
import { openEmailStore } from './email-store.mjs';
import { createGoogleVerifier } from './verify-google.mjs';

const clientId = '12345-aftertone-test.apps.googleusercontent.com';
const origin = 'https://aftertone.test';
const fixtures = Object.fromEntries([
  '/', '/index.html', '/app.js', '/assets/mark.svg', '/account/signin',
  '/account/signin.css', '/account/signin.js', '/account/signout',
].map(path => [path, ['text/plain', path]]));
const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
const key = { ...await exportJWK(publicKey), kid: 'test-key', alg: 'RS256' };
const keyResolver = createLocalJWKSet({ keys: [key] });

async function app(t, options = {}, deliverCode, workosFetch) {
  const DB = await localDatabase(':memory:');
  t.after(() => DB.close());
  const site = makeSite(fixtures, () => Response.json({ tracks: [] }), {
    verifierFactory: config => createGoogleVerifier({ ...config, keyResolver }),
    deliverCode, workosFetch,
  });
  const env = {
    DB, AFTERTONE_GOOGLE_CLIENT_ID: clientId, AFTERTONE_ORIGIN: origin,
    AFTERTONE_ACCESS_MODE: 'verified', ...options,
  };
  return (path, request = {}) => site.fetch(new Request(`${origin}${path}`, request), env);
}

function cookie(response, name) {
  return response.headers.getSetCookie().find(value => value.startsWith(`__Host-aftertone-${name}=`)).split(';')[0];
}

async function googleRequest(request, email, sub, overrides = {}, requestOrigin = origin, challengeCookie) {
  const challenge = await request('/api/auth/config', challengeCookie ? { headers: { cookie: challengeCookie } } : {});
  assert.equal(challenge.status, 200);
  const { nonce } = await challenge.json();
  const credential = await new SignJWT({ email, email_verified: true, nonce, ...overrides })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer('https://accounts.google.com').setAudience(clientId).setSubject(sub)
    .setIssuedAt().setExpirationTime('10m').sign(privateKey);
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: cookie(challenge, 'challenge'), origin: requestOrigin },
    body: JSON.stringify({ credential }),
  };
}

test('only the login screen and auth bootstrap are available before verification', async t => {
  const request = await app(t, { AFTERTONE_GOOGLE_CLIENT_ID: '' });
  assert.equal((await request('/')).headers.get('location'), '/account/signin');
  assert.equal((await request('/account/signin')).status, 200);
  assert.equal((await request('/account/signup')).status, 200);
  assert.equal((await request('/assets/mark.svg')).status, 200);
  assert.deepEqual(await (await request('/api/auth/config')).json(), { emailEnabled: false, googleEnabled: false });
  assert.equal((await request('/api/auth/email/start', post({ email: 'fixture@gmail.com' }))).status, 503);
  assert.equal((await request('/api/catalog?q=music')).status, 401);
  assert.equal((await request('/api/library', {
    headers: { 'oai-authenticated-user-id': 'forged', 'oai-authenticated-user-email': 'forged@example.test' },
  })).status, 401);
  assert.equal((await request('/app.js')).status, 404);
});

test('Google sign-in reuses a pending browser challenge on reload', async t => {
  const request = await app(t);
  const first = await request('/api/auth/config');
  const pending = cookie(first, 'challenge');
  const { nonce } = await first.json();
  const second = await request('/api/auth/config', { headers: { cookie: pending } });
  assert.equal(cookie(second, 'challenge'), pending);
  assert.equal((await second.json()).nonce, nonce);
  const login = await googleRequest(request, 'reload-fixture@gmail.com', 'reload-user', {}, origin, pending);
  assert.equal(login.headers.cookie, pending);
  assert.equal((await request('/api/auth/google', login)).status, 200);
});

test('verified accounts receive separate libraries in the same D1 database', async t => {
  const request = await app(t);
  const firstLogin = await googleRequest(request, 'first-fixture@gmail.com', 'user-1');
  const first = await request('/api/auth/google', firstLogin);
  assert.equal(first.status, 200);
  assert.match(first.headers.getSetCookie().join(' '), /HttpOnly; SameSite=Lax; Secure/);
  assert.equal((await request('/api/auth/google', firstLogin)).status, 400);

  const firstHeaders = { cookie: cookie(first, 'session') };
  assert.equal((await request('/', { headers: firstHeaders })).status, 200);
  assert.equal((await request('/api/catalog?q=music', { headers: firstHeaders })).status, 200);
  const changes = { liked: ['demo-song'], playlists: [] };
  const save = { method: 'PUT', headers: { ...firstHeaders, origin, 'content-type': 'application/json' }, body: JSON.stringify(changes) };
  assert.equal((await request('/api/library', save)).status, 200);

  const second = await request('/api/auth/google', await googleRequest(request, 'second-fixture@gmail.com', 'user-2'));
  assert.equal(second.status, 200);
  const secondHeaders = { cookie: cookie(second, 'session') };
  assert.deepEqual(await (await request('/api/library', { headers: secondHeaders })).json(), { liked: [], playlists: [] });
  assert.deepEqual(await (await request('/api/library', { headers: firstHeaders })).json(), changes);

  const logout = await request('/account/signout', { method: 'POST', headers: { ...firstHeaders, origin } });
  assert.equal(logout.headers.get('location'), '/account/signin');
  assert.equal((await request('/api/library', { headers: firstHeaders })).status, 401);
  assert.equal((await request('/api/library', { headers: secondHeaders })).status, 200);
});

test('wrong origins and unverified or ineligible accounts cannot sign in', async t => {
  const request = await app(t, { AFTERTONE_ACCESS_MODE: 'owner', AFTERTONE_OWNER_EMAIL: 'owner-fixture@gmail.com' });
  const crossOrigin = await googleRequest(request, 'owner-fixture@gmail.com', 'owner', {}, 'https://unrelated.test');
  assert.equal((await request('/api/auth/google', crossOrigin)).status, 403);
  const unverified = await googleRequest(request, 'owner-fixture@gmail.com', 'owner', { email_verified: false });
  assert.equal((await request('/api/auth/google', unverified)).status, 401);
  const outsider = await googleRequest(request, 'outsider-fixture@gmail.com', 'outsider');
  assert.equal((await request('/api/auth/google', outsider)).status, 403);
  const authorized = await googleRequest(request, 'owner-fixture@gmail.com', 'owner');
  assert.equal((await request('/api/auth/google', authorized)).status, 200);
});

function post(value, cookieHeader, requestOrigin = origin) {
  return {
    method: 'POST', headers: { 'content-type': 'application/json', origin: requestOrigin, ...(cookieHeader ? { cookie: cookieHeader } : {}) },
    body: JSON.stringify(value),
  };
}

const emailSettings = {
  AFTERTONE_RESEND_API_KEY: 're_test_only_fixture_key',
  AFTERTONE_EMAIL_FROM: 'Aftertone <signin@aftertone.example>',
  AFTERTONE_EMAIL_CODE_SECRET: 'a'.repeat(43),
};

test('verified email creates an account, blocks code replay, and links a later Google sign-in', async t => {
  const delivered = [];
  const request = await app(t, emailSettings, async (_env, message) => delivered.push(message));
  const config = await (await request('/api/auth/config')).json();
  assert.equal(config.emailEnabled, true);
  assert.equal(config.googleEnabled, true);
  const email = 'email-fixture@gmail.com';
  const foreign = await request('/api/auth/email/start', post({ email }, '', 'https://other.test'));
  assert.equal(foreign.status, 403);
  assert.equal(delivered.length, 0);
  const start = await request('/api/auth/email/start', post({ email }));
  assert.equal(start.status, 202);
  assert.deepEqual(await start.json(), { sent: true });
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].email, email);
  assert.equal((await request('/api/auth/email/start', post({ email }))).status, 429);
  const emailCookie = cookie(start, 'email');
  const code = delivered[0].code;
  const wrong = code === '123456' ? '654321' : '123456';
  assert.equal((await request('/api/auth/email/verify', post({ code: wrong }, emailCookie))).status, 400);
  const emailLogin = await request('/api/auth/email/verify', post({ code }, emailCookie));
  assert.equal(emailLogin.status, 200);
  assert.equal((await request('/api/auth/email/verify', post({ code }, emailCookie))).status, 400);
  const emailSession = cookie(emailLogin, 'session');
  const verified = await (await request('/api/session', { headers: { cookie: emailSession } })).json();
  assert.equal(verified.user.email, email);

  const changes = { liked: ['email-demo'], playlists: [] };
  const saved = await request('/api/library', { ...post(changes, emailSession), method: 'PUT' });
  assert.equal(saved.status, 200);
  const googleLogin = await request('/api/auth/google', await googleRequest(request, email, 'same-verified-google-user'));
  assert.equal(googleLogin.status, 200);
  const headers = { cookie: cookie(googleLogin, 'session') };
  const sameAccount = await (await request('/api/session', { headers })).json();
  assert.equal(sameAccount.user.id, verified.user.id);
  assert.deepEqual(await (await request('/api/library', { headers })).json(), changes);
});

test('failed delivery exposes no code and grants no session', async t => {
  const request = await app(t, emailSettings, async () => { throw new Error('Delivery fixture failure'); });
  const failure = await request('/api/auth/email/start', post({ email: 'failed-fixture@gmail.com' }));
  assert.equal(failure.status, 503);
  assert.deepEqual(failure.headers.getSetCookie(), []);
  assert.equal((await request('/api/library')).status, 401);
});

const managedSettings = {
  AFTERTONE_WORKOS_CLIENT_ID: 'client_aftertone_fixture_1234567890',
  AFTERTONE_WORKOS_API_KEY: 'sk_live_fixture_only_12345678901234567890',
  AFTERTONE_EMAIL_CODE_SECRET: emailSettings.AFTERTONE_EMAIL_CODE_SECRET,
};

test('managed email sends one code, validates the provider and shares the existing Google account', async t => {
  const email = 'managed-fixture@gmail.com';
  const code = '084260';
  const radarAttempt = 'radar_auth_attempt_01HXYZ123';
  let deliveryCount = 0;
  let verifiedCount = 0;
  let providerProfile = { email: 'other-address@gmail.com', email_verified: true };
  let method = 'MagicAuth';
  const workosFetch = async (url, request) => {
    assert.equal(request.method, 'POST');
    assert.equal(request.redirect, 'manual');
    assert.equal(request.headers.Authorization, `Bearer ${managedSettings.AFTERTONE_WORKOS_API_KEY}`);
    const body = JSON.parse(request.body);
    assert.equal(body.email, email);
    if (url === 'https://api.workos.com/user_management/magic_auth') {
      deliveryCount += 1;
      assert.equal(body.code, undefined);
      return Response.json({ object: 'magic_auth', code, email, radar_auth_attempt_id: radarAttempt,
        expires_at: new Date(Date.now() + 600_000).toISOString() });
    }
    assert.equal(url, 'https://api.workos.com/user_management/authenticate');
    assert.equal(body.code, code);
    assert.equal(body.grant_type, 'urn:workos:oauth:grant-type:magic-auth:code');
    assert.equal(body.client_id, managedSettings.AFTERTONE_WORKOS_CLIENT_ID);
    assert.equal(body.client_secret, managedSettings.AFTERTONE_WORKOS_API_KEY);
    assert.equal(body.radar_auth_attempt_id, radarAttempt);
    verifiedCount += 1;
    return Response.json({ user: providerProfile, authentication_method: method, access_token: 'workos-fixture-only' });
  };
  const request = await app(t, { ...emailSettings, ...managedSettings }, async () => assert.fail('Unexpected Resend delivery'), workosFetch);
  const config = await (await request('/api/auth/config')).json();
  assert.equal(config.emailEnabled, true);
  assert.equal(config.googleEnabled, true);
  assert.equal(JSON.stringify(config).includes(managedSettings.AFTERTONE_WORKOS_API_KEY), false);

  const start = await request('/api/auth/email/start', post({ email }));
  assert.equal(start.status, 202);
  assert.deepEqual(await start.json(), { sent: true });
  const emailCookie = cookie(start, 'email');
  assert.match(emailCookie, /^__Host-aftertone-email=[A-Za-z0-9_-]{43}$/);
  assert.equal((await request('/api/auth/email/start', post({ email }))).status, 429);
  assert.equal(deliveryCount, 1);
  assert.equal((await request('/api/auth/email/verify', post({ code: '111111' }, emailCookie))).status, 400);
  assert.equal(verifiedCount, 0);
  assert.equal((await request('/api/auth/email/verify', post({ code }, emailCookie))).status, 400);
  providerProfile = { email, email_verified: true };
  method = 'GoogleOAuth';
  assert.equal((await request('/api/auth/email/verify', post({ code }, emailCookie))).status, 400);
  method = 'MagicAuth';
  providerProfile.email_verified = false;
  assert.equal((await request('/api/auth/email/verify', post({ code }, emailCookie))).status, 400);
  providerProfile.email_verified = true;
  const responses = await Promise.all([1, 2].map(() => request('/api/auth/email/verify', post({ code }, emailCookie))));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 400]);
  const emailSession = cookie(responses.find(response => response.ok), 'session');
  const user = (await (await request('/api/session', { headers: { cookie: emailSession } })).json()).user;
  assert.equal(user.email, email);

  const google = await request('/api/auth/google', await googleRequest(request, email, 'managed-same-google-account'));
  assert.equal(google.status, 200);
  const googleSession = cookie(google, 'session');
  const googleUser = (await (await request('/api/session', { headers: { cookie: googleSession } })).json()).user;
  assert.equal(googleUser.id, user.id);
});

test('managed email outages fail without duplicate email delivery and keep the rate limit', async t => {
  let attempts = 0;
  const request = await app(t, { ...emailSettings, ...managedSettings }, async () => assert.fail('Unexpected Resend delivery'), async () => {
    attempts += 1;
    return Response.json({ message: 'Fixture provider data' }, { status: 503 });
  });
  const payload = post({ email: 'unavailable-fixture@gmail.com' });
  const failure = await request('/api/auth/email/start', payload);
  assert.equal(failure.status, 503);
  assert.deepEqual(failure.headers.getSetCookie(), []);
  assert.doesNotMatch(await failure.text(), /Fixture provider data/);
  assert.equal((await request('/api/auth/email/start', payload)).status, 429);
  assert.equal(attempts, 1);
});

test('a duplicate managed email submission shares a single provider verification', async t => {
  const DB = await localDatabase(':memory:');
  t.after(() => DB.close());
  const store = openEmailStore(DB, managedSettings.AFTERTONE_EMAIL_CODE_SECRET);
  const email = 'repeat-fixture@gmail.com';
  const code = '065432';
  const { challengeToken } = await store.issueManagedCode({ email }, async () => ({
    code, expiresAt: Date.now() + 600_000, radarAttempt: '',
  }));
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let providerCalls = 0;
  const verify = async () => {
    providerCalls += 1;
    if (providerCalls === 1) {
      started.resolve();
      await finish.promise;
    }
    return true;
  };
  const first = store.verifyCode({ challengeToken, code }, verify);
  await started.promise;
  let repeated;
  try { repeated = await store.verifyCode({ challengeToken, code }, verify); }
  finally { finish.resolve(); }
  assert.equal((await first).user.email, email);
  assert.equal(repeated, null);
  assert.equal(providerCalls, 1);
});
