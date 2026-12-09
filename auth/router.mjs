import { createGoogleVerifier } from './verify-google.mjs';
import { openAuthStore } from './store.mjs';
import { openEmailStore } from './email-store.mjs';
import { isDeliveryEmail, resendConfigured, sendCode } from './send-code.mjs';
import { issueWorkosCode, verifyWorkosCode, workosEmailConfigured } from './workos-email.mjs';
import { readJson } from '../request-body.mjs';

const signInPath = '/account/signin';
const signUpPath = '/account/signup';
const signOutPath = '/account/signout';
const publicAssets = new Set(['/account/signin.css', '/account/signin.js', '/assets/mark.svg']);
const authHeaders = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'x-robots-tag': 'noindex, nofollow',
};
const signInPolicy = [
  "default-src 'self'",
  "script-src 'self' https://accounts.google.com/gsi/client",
  "style-src 'self' https://accounts.google.com/gsi/style",
  "connect-src 'self' https://accounts.google.com/gsi/",
  'frame-src https://accounts.google.com/gsi/',
  "img-src 'self'",
  "base-uri 'none'",
  "object-src 'none'",
  "form-action 'self'",
].join('; ');

function settings(env, request) {
  const secure = new URL(request.url).protocol === 'https:';
  const clientId = String(env.AFTERTONE_GOOGLE_CLIENT_ID ?? '').trim();
  const ownerEmail = String(env.AFTERTONE_OWNER_EMAIL ?? '').trim().toLowerCase();
  const access = env.AFTERTONE_ACCESS_MODE === 'verified' ? 'verified' : 'owner';
  const candidate = String(env.AFTERTONE_ORIGIN ?? '').trim();
  let origin = '';
  try {
    const url = new URL(candidate);
    const allowedProtocol = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === 'localhost');
    if (allowedProtocol && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash) origin = url.origin;
  } catch { /* Missing configuration keeps the site locked. */ }
  const ready = Boolean(env.DB && origin && (access === 'verified' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ownerEmail)));
  const googleEnabled = ready && /^\d+-[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(clientId);
  const emailSecret = env.AFTERTONE_EMAIL_CODE_SECRET;
  const managedEmail = workosEmailConfigured(env);
  const emailEnabled = ready && (managedEmail || resendConfigured(env))
    && typeof emailSecret === 'string' && /^[A-Za-z0-9_-]{43}$/.test(emailSecret);
  return { clientId, ownerEmail, access, origin, googleEnabled, emailEnabled, managedEmail, secure: origin ? origin.startsWith('https:') : secure };
}

function cookieName(label, secure) {
  return `${secure ? '__Host-' : ''}aftertone-${label}`;
}

function readCookie(request, key) {
  for (const pair of (request.headers.get('cookie') ?? '').split(';')) {
    const entry = pair.trim();
    const separator = entry.indexOf('=');
    if (separator === -1) continue;
    const name = entry.slice(0, separator);
    const value = entry.slice(separator + 1);
    if (name === key) return /^[A-Za-z0-9_-]{43}$/.test(value ?? '') ? value : '';
  }
  return '';
}

function cookie(label, value, seconds, secure) {
  return `${cookieName(label, secure)}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function headersWithCookies(cookies = []) {
  const headers = new Headers(authHeaders);
  for (const value of cookies) headers.append('set-cookie', value);
  return headers;
}

function json(value, status = 200, cookies) {
  return Response.json(value, { status, headers: headersWithCookies(cookies) });
}

function redirect(path, cookies) {
  const headers = headersWithCookies(cookies);
  headers.set('location', path);
  return new Response(null, { status: 303, headers });
}

function assetResponse(request, [type, body], secure) {
  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      ...authHeaders,
      'content-type': type,
      'content-security-policy': signInPolicy,
      'cross-origin-opener-policy': 'same-origin-allow-popups',
      'referrer-policy': secure ? 'strict-origin-when-cross-origin' : 'no-referrer-when-downgrade',
    },
  });
}

function methodNotAllowed(allow) {
  return new Response(null, { status: 405, headers: { ...authHeaders, allow } });
}

const maySignIn = (profile, config) => config.access === 'verified' || profile.email.toLowerCase() === config.ownerEmail;

async function emailIdempotencyKey(token) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return `aftertone-${[...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')}`;
}

export function createAuthRouter(assets, { verifierFactory = createGoogleVerifier, deliverCode = sendCode, workosFetch } = {}) {
  const verifiers = new Map();

  function getVerifier(clientId) {
    if (!verifiers.has(clientId)) {
      verifiers.clear();
      verifiers.set(clientId, verifierFactory({ clientId }));
    }
    return verifiers.get(clientId);
  }

  return async function authenticate(request, env) {
    const path = new URL(request.url).pathname;
    const config = settings(env, request);
    const { secure, emailEnabled, googleEnabled } = config;
    const view = request.method === 'GET' || request.method === 'HEAD';
    if (publicAssets.has(path)) {
      return { response: view ? assetResponse(request, assets[path], secure) : methodNotAllowed('GET, HEAD') };
    }

    const token = readCookie(request, cookieName('session', secure));
    const challenge = readCookie(request, cookieName('challenge', secure));
    const emailChallenge = readCookie(request, cookieName('email', secure));
    const store = emailEnabled || googleEnabled ? openAuthStore(env.DB) : null;
    const savedUser = token && store ? await store.userForToken(token) : null;
    const user = savedUser && maySignIn(savedUser, config) ? savedUser : null;
    const requestOrigin = request.headers.get('origin');
    const sameOrigin = requestOrigin === config.origin;

    if (path === signInPath || path === signUpPath) {
      if (!view) return { response: methodNotAllowed('GET, HEAD') };
      if (user) return { response: redirect('/') };
      return { response: assetResponse(request, assets[path === signUpPath ? signInPath : path], secure) };
    }

    if (path === '/api/auth/config') {
      if (request.method !== 'GET') return { response: methodNotAllowed('GET') };
      const fetchSite = request.headers.get('sec-fetch-site');
      if (fetchSite === 'cross-site' || fetchSite === 'same-site' || (requestOrigin !== null && !sameOrigin)) {
        return { response: json({ error: 'Open Aftertone directly to sign in.' }, 403) };
      }
      if (user) return { response: json({ signedIn: true }) };
      const methods = { emailEnabled, googleEnabled };
      if (!googleEnabled) return { response: json(methods) };
      let entry;
      try { entry = await store.issueChallenge(challenge); }
      catch (error) {
        if (error.code !== 'AUTH_CHALLENGE_LIMIT') throw error;
        return { response: json({ ...methods, googleEnabled: false, error: 'Please try Google sign-in again shortly.' }) };
      }
      return { response: json({ ...methods, clientId: config.clientId, nonce: entry.nonce }, 200,
        [cookie('challenge', entry.challengeToken, entry.expiresIn, secure)]) };
    }

    if (path === '/api/auth/google') {
      if (request.method !== 'POST') return { response: methodNotAllowed('POST') };
      if (!googleEnabled) return { response: json({ error: 'Google sign-in is awaiting setup.' }, 503) };
      if (!sameOrigin) return { response: json({ error: 'Open Aftertone directly to sign in.' }, 403) };
      if (user) return { response: json({ signedIn: true }) };
      const body = challenge ? await readJson(request, 12_288) : null;
      const credential = body?.credential;
      if (typeof credential !== 'string' || !credential || credential.length > 11_000) {
        return { response: json({ error: 'Refresh Aftertone and try signing in again.' }, 400) };
      }
      if (!(await store.hasChallenge(challenge))) return { response: json({ error: 'Your sign-in expired. Refresh Aftertone and try again.' }, 400) };
      let profile;
      try { profile = await getVerifier(config.clientId)(credential); }
      catch { return { response: json({ error: 'Google sign-in could not be verified. Please try again.' }, 401) }; }
      if (!maySignIn(profile, config)) return { response: json({ error: 'This Google account does not have access to Aftertone.' }, 403) };
      const session = await store.signIn({ ...profile, challengeToken: challenge });
      if (!session) return { response: json({ error: 'Your sign-in expired. Refresh Aftertone and try again.' }, 400) };
      if (token) await store.revoke(token);
      return { response: json({ signedIn: true }, 200, [cookie('challenge', '', 0, secure), cookie('email', '', 0, secure), cookie('session', session.token, 604800, secure)]) };
    }

    if (path === '/api/auth/email/start' || path === '/api/auth/email/verify') {
      if (request.method !== 'POST') return { response: methodNotAllowed('POST') };
      if (!emailEnabled) return { response: json({ error: 'Email sign-in is awaiting setup.' }, 503) };
      if (!sameOrigin) return { response: json({ error: 'Open Aftertone directly to sign in.' }, 403) };
      if (user) return { response: json({ signedIn: true }) };
      const emailStore = openEmailStore(env.DB, env.AFTERTONE_EMAIL_CODE_SECRET);
      const clientAddress = request.headers.get('cf-connecting-ip') ?? '';
      const body = await readJson(request, 2048);
      if (path.endsWith('/start')) {
        const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
        if (!isDeliveryEmail(email)) {
          return { response: json({ error: 'Enter a valid email address.' }, 400) };
        }
        if (!maySignIn({ email }, config)) return { response: json({ sent: true }, 202) };
        const delivery = { email, clientAddress };
        let issued;
        try {
          issued = config.managedEmail
            ? await emailStore.issueManagedCode(delivery, () => issueWorkosCode(env, delivery, workosFetch))
            : await emailStore.issueCode(delivery);
          if (issued && !config.managedEmail) {
            await deliverCode(env, { email, code: issued.code, idempotencyKey: await emailIdempotencyKey(issued.challengeToken) });
          }
        } catch {
          if (issued) await emailStore.cancelCode(issued.challengeToken);
          return { response: json({ error: 'Aftertone couldn’t send a code. Please try again later.' }, 503) };
        }
        if (!issued) return { response: json({ error: 'Please wait before requesting another code.' }, 429) };
        if (emailChallenge) await emailStore.cancelCode(emailChallenge);
        return { response: json({ sent: true }, 202, [cookie('email', issued.challengeToken, 600, secure)]) };
      }
      if (!emailChallenge || typeof body?.code !== 'string' || !/^\d{6}$/.test(body.code)) {
        return { response: json({ error: 'Enter the six-digit code from your email.' }, 400) };
      }
      let session;
      try {
        const verifyManaged = config.managedEmail
          ? profile => verifyWorkosCode(env, { ...profile, clientAddress }, workosFetch) : undefined;
        session = await emailStore.verifyCode({ challengeToken: emailChallenge, code: body.code }, verifyManaged);
      } catch {
        return { response: json({ error: 'Aftertone couldn’t verify your code. Please try again.' }, 503) };
      }
      if (!session || !maySignIn(session.user, config)) {
        if (session) await store.revoke(session.token);
        return { response: json({ error: 'This code didn’t match or has expired.' }, 400) };
      }
      if (token) await store.revoke(token);
      return { response: json({ signedIn: true }, 200, [cookie('challenge', '', 0, secure), cookie('email', '', 0, secure), cookie('session', session.token, 604800, secure)]) };
    }

    if (path === signOutPath) {
      if (view) return { response: user ? assetResponse(request, assets[signOutPath], secure) : redirect(signInPath) };
      if (request.method !== 'POST') return { response: methodNotAllowed('GET, HEAD, POST') };
      if (!sameOrigin) return { response: json({ error: 'Open Aftertone directly to sign out.' }, 403) };
      if (store && token) await store.revoke(token);
      return { response: redirect(signInPath, [cookie('session', '', 0, secure), cookie('challenge', '', 0, secure), cookie('email', '', 0, secure)]) };
    }

    if (path === '/api/session') {
      if (request.method !== 'GET') return { response: methodNotAllowed('GET') };
      return { response: json({ user, signInUrl: signInPath, signOutUrl: signOutPath }) };
    }

    if (user) return { user, trustedOrigin: config.origin };
    if (path.startsWith('/api/')) return { response: json({ error: 'Sign in to open Aftertone.' }, 401) };
    if (view && (path === '/' || path === '/index.html')) return { response: redirect(signInPath) };
    return { response: new Response(null, { status: 404, headers: authHeaders }) };
  };
}
