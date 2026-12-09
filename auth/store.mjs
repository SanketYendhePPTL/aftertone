const minute = 60_000;
const challengeLifetime = 5 * minute;
const sessionLifetime = 7 * 24 * 60 * minute;
const maxPendingChallenges = 4096;
const maxSessions = 32;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const encoder = new TextEncoder();

function isToken(value) {
  return typeof value === 'string' && tokenPattern.test(value);
}

function encodeToken(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function newToken() {
  return encodeToken(crypto.getRandomValues(new Uint8Array(32)));
}

async function nonceForToken(token) {
  // The cookie stays private. A derived nonce lets reloads reuse the challenge without storing it in plaintext.
  const bytes = await crypto.subtle.digest('SHA-256', encoder.encode(`aftertone-google-challenge-v1\0${token}`));
  return encodeToken(new Uint8Array(bytes));
}

async function digest(value) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function openAuthStore(DB) {
  const matchingChallenge = 'token_hash = ? AND nonce_hash = ? AND expires_at > ?';
  const validChallenge = `EXISTS (SELECT 1 FROM auth_challenges WHERE ${matchingChallenge})`;
  const sessionUser = `
    SELECT auth_users.id, auth_users.name, auth_users.email
    FROM auth_sessions INNER JOIN auth_users ON auth_sessions.user_id = auth_users.id
    WHERE auth_sessions.token_hash = ? AND auth_sessions.expires_at > ?
  `;

  return {
    async issueChallenge(existingToken) {
      if (isToken(existingToken)) {
        const nonce = await nonceForToken(existingToken);
        const [tokenHash, nonceHash] = await Promise.all([digest(existingToken), digest(nonce)]);
        const record = await DB.prepare(`SELECT expires_at FROM auth_challenges WHERE ${matchingChallenge}`)
          .bind(tokenHash, nonceHash, Date.now()).first();
        const remaining = (record?.expires_at ?? 0) - Date.now();
        if (remaining > 0) return { nonce, challengeToken: existingToken, expiresIn: Math.ceil(remaining / 1000) };
      }
      const challengeToken = newToken();
      const nonce = await nonceForToken(challengeToken);
      const [tokenHash, nonceHash] = await Promise.all([digest(challengeToken), digest(nonce)]);
      const now = Date.now();
      const [, , saved] = await DB.batch([
        DB.prepare('DELETE FROM auth_challenges WHERE expires_at <= ?').bind(now),
        DB.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').bind(now),
        DB.prepare(`
          INSERT INTO auth_challenges (token_hash, nonce_hash, expires_at)
          SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM auth_challenges) < ?
        `).bind(tokenHash, nonceHash, now + challengeLifetime, maxPendingChallenges),
      ]);
      if (!saved.meta.changes) {
        const error = new Error('Too many sign-in attempts. Try again in a few minutes.');
        error.code = 'AUTH_CHALLENGE_LIMIT';
        throw error;
      }
      return { nonce, challengeToken, expiresIn: challengeLifetime / 1000 };
    },

    async hasChallenge(challengeToken) {
      if (!isToken(challengeToken)) return false;
      const challengeHash = await digest(challengeToken);
      const found = await DB.prepare('SELECT 1 FROM auth_challenges WHERE token_hash = ? AND expires_at > ?')
        .bind(challengeHash, Date.now()).first();
      return Boolean(found);
    },

    // Identity fields must come from a verified Google ID token.
    async signIn(identity) {
      const { challengeToken, nonce, subject, email, name } = identity ?? {};
      if (!isToken(challengeToken) || !isToken(nonce)) return null;
      if (typeof subject !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(subject)) return null;
      if (typeof email !== 'string' || email.length > 254 || !/^[^@\s\x00-\x1f\x7f]+@[^@\s\x00-\x1f\x7f]+$/.test(email)) return null;
      const cleanName = typeof name === 'string' ? name.slice(0, 512).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 160) : '';
      const displayName = cleanName || email.split('@')[0].slice(0, 160);
      const token = newToken();
      const [challengeHash, nonceHash, sessionHash] = await Promise.all([digest(challengeToken), digest(nonce), digest(token)]);
      const now = Date.now();
      const challenge = [challengeHash, nonceHash, now];

      // The writes and challenge consumption commit together. Each write is gated by the
      // live challenge or the new session, so a replay cannot create or modify an account.
      const [, , , , consumed, account] = await DB.batch([
        DB.prepare(`
          UPDATE auth_users SET google_subject = ?
          WHERE email = ? AND google_subject LIKE 'email:%'
            AND (SELECT COUNT(*) FROM auth_users WHERE email = ?) = 1
            AND NOT EXISTS (SELECT 1 FROM auth_users WHERE google_subject = ?)
            AND ${validChallenge}
        `).bind(subject, email, email, subject, ...challenge),
        DB.prepare(`
          INSERT INTO auth_users (id, google_subject, email, name)
          SELECT ?, ?, ?, ? WHERE ${validChallenge}
          ON CONFLICT (google_subject) DO UPDATE SET email = excluded.email, name = excluded.name
        `).bind(crypto.randomUUID(), subject, email, displayName, ...challenge),
        DB.prepare(`
          INSERT INTO auth_sessions (token_hash, user_id, expires_at)
          SELECT ?, id, ? FROM auth_users WHERE google_subject = ? AND ${validChallenge}
        `).bind(sessionHash, now + sessionLifetime, subject, ...challenge),
        DB.prepare(`
          DELETE FROM auth_sessions WHERE token_hash IN (
            SELECT token_hash FROM auth_sessions
            WHERE user_id = (SELECT user_id FROM auth_sessions WHERE token_hash = ?) AND token_hash <> ?
            ORDER BY expires_at DESC, token_hash LIMIT -1 OFFSET ?
          )
        `).bind(sessionHash, sessionHash, maxSessions - 1),
        DB.prepare(`DELETE FROM auth_challenges WHERE ${matchingChallenge} RETURNING token_hash`).bind(...challenge),
        DB.prepare(sessionUser).bind(sessionHash, now),
      ]);
      const user = account.results[0];
      return consumed.meta.changes === 1 && user ? { user, token } : null;
    },

    async userForToken(token) {
      if (!isToken(token)) return null;
      return DB.prepare(sessionUser).bind(await digest(token), Date.now()).first();
    },

    async revoke(token) {
      if (!isToken(token)) return false;
      const removed = await DB.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').bind(await digest(token)).run();
      return removed.meta.changes > 0;
    },
  };
}
