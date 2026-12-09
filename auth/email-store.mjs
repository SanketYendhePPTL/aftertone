const minute = 60_000;
const hour = 60 * minute;
const codeLifetime = 10 * minute;
const sessionLifetime = 7 * 24 * hour;
const messageLimits = { email: 5, address: 20, total: 100 };
const maxAttempts = 5;
const maxSessions = 32;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const codePattern = /^\d{6}$/;
const workosPending = 'workos:pending';
const workosVerifying = 'workos:verify:';
const emailPattern = /^[^@\s<>"(),:;\[\]\\\x00-\x1f\x7f]{1,64}@(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/;
const encoder = new TextEncoder();

function isToken(value) {
  return typeof value === 'string' && tokenPattern.test(value);
}

function makeToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function makeCode() {
  const size = 1_000_000;
  const ceiling = Math.floor(2 ** 32 / size) * size;
  const sample = new Uint32Array(1);
  do crypto.getRandomValues(sample); while (sample[0] >= ceiling);
  return String(sample[0] % size).padStart(6, '0');
}

function encodeHex(buffer) {
  return Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function hashToken(token) {
  return encodeHex(await crypto.subtle.digest('SHA-256', encoder.encode(token)));
}

export function openEmailStore(DB, secret) {
  const keyBytes = typeof secret === 'string' && secret.length <= 512 ? encoder.encode(secret) : null;
  if (!keyBytes || keyBytes.length < 32) throw new TypeError('Configure an email sign-in secret of at least 32 bytes.');
  let key;
  async function keyedHash(scope, value) {
    key ??= crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return encodeHex(await crypto.subtle.sign('HMAC', await key, encoder.encode(`${scope}\0${value}`)));
  }

  async function reserveCode(input, managed = false) {
    const { email, clientAddress } = input ?? {};
    if (typeof email !== 'string' || email.length > 254) return null;
    const address = email.trim().toLowerCase();
    if (!emailPattern.test(address)) return null;
    const client = typeof clientAddress === 'string' && clientAddress.length <= 128 && clientAddress.trim()
      ? clientAddress.trim().toLowerCase() : 'unknown';
    const code = managed ? null : makeCode();
    const challengeToken = makeToken();
    const [tokenHash, codeHash, emailHash, addressHash] = await Promise.all([
      hashToken(challengeToken),
      managed ? workosPending : keyedHash('email-otp', `${challengeToken}\0${code}`),
      keyedHash('email-rate', address),
      keyedHash('address-rate', client),
    ]);
    const now = Date.now();
    const [, , , issued] = await DB.batch([
      DB.prepare('DELETE FROM auth_email_issuances WHERE issued_at <= ?').bind(now - hour),
      DB.prepare('DELETE FROM auth_email_challenges WHERE expires_at <= ?').bind(now),
      DB.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').bind(now),
      DB.prepare(`
        INSERT INTO auth_email_issuances (token_hash, email_hash, address_hash, issued_at)
        SELECT ?, ?, ?, ?
        WHERE NOT EXISTS (SELECT 1 FROM auth_email_issuances WHERE email_hash = ? AND issued_at > ?)
          AND (SELECT COUNT(*) FROM auth_email_issuances WHERE email_hash = ?) < ?
          AND (SELECT COUNT(*) FROM auth_email_issuances WHERE address_hash = ?) < ?
          AND (SELECT COUNT(*) FROM auth_email_issuances) < ?
      `).bind(tokenHash, emailHash, addressHash, now, emailHash, now - minute,
        emailHash, messageLimits.email, addressHash, messageLimits.address, messageLimits.total),
      DB.prepare(`
        INSERT INTO auth_email_challenges (token_hash, code_hash, email, expires_at)
        SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM auth_email_issuances WHERE token_hash = ?)
      `).bind(tokenHash, codeHash, address, now + codeLifetime, tokenHash),
    ]);
    return issued.meta.changes === 1 ? { challengeToken, code } : null;
  }

  async function cancelCode(challengeToken) {
    if (!isToken(challengeToken)) return false;
    const result = await DB.prepare('DELETE FROM auth_email_challenges WHERE token_hash = ?')
      .bind(await hashToken(challengeToken)).run();
    return result.meta.changes === 1;
  }

  async function consumeCode(challengeHash, codeHash, attemptsLimit = maxAttempts) {
    const token = makeToken();
    const sessionHash = await hashToken(token);
    const now = Date.now();
    const challenge = [challengeHash, codeHash, now, attemptsLimit];
    const validCode = 'c.token_hash = ? AND c.code_hash = ? AND c.expires_at > ? AND c.attempts < ?';

    // A valid code creates at most one session. Invalid guesses only increment the remaining challenge.
    const [, , , consumed, , account] = await DB.batch([
      DB.prepare(`
        INSERT INTO auth_users (id, google_subject, email, name)
        SELECT ?, ?, c.email, substr(c.email, 1, instr(c.email, '@') - 1)
        FROM auth_email_challenges AS c
        WHERE ${validCode} AND NOT EXISTS (SELECT 1 FROM auth_users WHERE email = c.email)
      `).bind(crypto.randomUUID(), `email:${crypto.randomUUID()}`, ...challenge),
      DB.prepare(`
        INSERT INTO auth_sessions (token_hash, user_id, expires_at)
        SELECT ?, u.id, ? FROM auth_email_challenges AS c INNER JOIN auth_users AS u ON u.email = c.email
        WHERE ${validCode} AND (SELECT COUNT(*) FROM auth_users WHERE email = c.email) = 1
      `).bind(sessionHash, now + sessionLifetime, ...challenge),
      DB.prepare(`
        DELETE FROM auth_sessions WHERE token_hash IN (
          SELECT token_hash FROM auth_sessions
          WHERE user_id = (SELECT user_id FROM auth_sessions WHERE token_hash = ?) AND token_hash <> ?
          ORDER BY expires_at DESC, token_hash LIMIT -1 OFFSET ?
        )
      `).bind(sessionHash, sessionHash, maxSessions - 1),
      DB.prepare(`DELETE FROM auth_email_challenges AS c WHERE ${validCode}`).bind(...challenge),
      DB.prepare(`
        UPDATE auth_email_challenges SET attempts = attempts + 1
        WHERE token_hash = ? AND expires_at > ? AND attempts < ? AND code_hash NOT GLOB 'workos:*'
      `).bind(challengeHash, now, maxAttempts),
      DB.prepare(`
        SELECT u.id, u.name, u.email FROM auth_sessions AS s INNER JOIN auth_users AS u ON s.user_id = u.id
        WHERE s.token_hash = ? AND s.expires_at > ?
      `).bind(sessionHash, now),
    ]);
    const user = account.results[0];
    return consumed.meta.changes === 1 && user ? { token, user } : null;
  }

  return {
    issueCode: reserveCode,
    cancelCode,

    async issueManagedCode(input, issue) {
      let reserved;
      try { reserved = await reserveCode(input, true); }
      catch {
        console.error('Aftertone email could not reserve a challenge');
        throw new Error('Managed email sign-in is unavailable.');
      }
      if (!reserved) return null;
      const { challengeToken } = reserved;
      try {
        const { code, expiresAt, radarAttempt } = await issue();
        const [challengeHash, proof] = await Promise.all([
          hashToken(challengeToken), keyedHash('workos-otp', `${challengeToken}\0${code}`),
        ]);
        const attached = await DB.prepare(`
          UPDATE auth_email_challenges SET code_hash = ?, expires_at = MIN(expires_at, ?)
          WHERE token_hash = ? AND code_hash = ? AND expires_at > ?
        `).bind(`workos:${proof}:${radarAttempt}`, expiresAt, challengeHash, workosPending, Date.now()).run();
        if (attached.meta.changes !== 1) {
          console.error('Aftertone email could not attach the WorkOS challenge');
          throw new Error('Email challenge expired during delivery.');
        }
        return { challengeToken };
      } catch {
        await cancelCode(challengeToken);
        throw new Error('Managed email sign-in is unavailable.');
      }
    },

    async verifyCode(input, verifyManaged) {
      const { challengeToken, code } = input ?? {};
      if (!isToken(challengeToken) || typeof code !== 'string' || !codePattern.test(code)) return null;
      const challengeHash = await hashToken(challengeToken);
      if (verifyManaged) {
        const entry = await DB.prepare(`
          SELECT email, code_hash FROM auth_email_challenges
          WHERE token_hash = ? AND expires_at > ? AND attempts < ?
        `).bind(challengeHash, Date.now(), maxAttempts).first();
        if (!entry) return null;
        if (entry.code_hash.startsWith('workos:')) {
          if (entry.code_hash === workosPending || entry.code_hash.startsWith(workosVerifying)) return null;
          const [, savedProof, radarAttempt] = entry.code_hash.split(':');
          const proof = await keyedHash('workos-otp', `${challengeToken}\0${code}`);
          const confirmed = proof === savedProof;
          const claim = confirmed ? `${workosVerifying}${makeToken()}` : entry.code_hash;
          // Claim the exact challenge before redeeming the code with WorkOS. Concurrent retries
          // only reach the upstream provider once, and wrong guesses still count toward the limit.
          const update = await DB.prepare(`
            UPDATE auth_email_challenges SET attempts = attempts + 1, code_hash = ?
            WHERE token_hash = ? AND code_hash = ? AND expires_at > ? AND attempts < ?
          `).bind(claim, challengeHash, entry.code_hash, Date.now(), maxAttempts).run();
          if (!confirmed || update.meta.changes !== 1) return null;
          let session;
          try {
            if (await verifyManaged({ email: entry.email, code, radarAttempt })) {
              // The claim already counted this submission. The fifth correct attempt can finish.
              session = await consumeCode(challengeHash, claim, maxAttempts + 1);
            }
            return session ?? null;
          } finally {
            if (!session) {
              await DB.prepare('UPDATE auth_email_challenges SET code_hash = ? WHERE token_hash = ? AND code_hash = ?')
                .bind(entry.code_hash, challengeHash, claim).run();
            }
          }
        }
      }
      return consumeCode(challengeHash, await keyedHash('email-otp', `${challengeToken}\0${code}`));
    },
  };
}
