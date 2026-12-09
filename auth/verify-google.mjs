import { createRemoteJWKSet, customFetch, jwtVerify } from 'jose';

const jwksUrl = new URL('https://www.googleapis.com/oauth2/v3/certs');
const jwksOptions = { timeoutDuration: 5000, cooldownDuration: 30_000, cacheMaxAge: 300_000 };
const googleKeys = createRemoteJWKSet(jwksUrl, jwksOptions);
const issuer = ['https://accounts.google.com', 'accounts.google.com'];
const maxTokenAge = 3600;
const clockTolerance = 30;
const opaqueId = /^[A-Za-z0-9_-]{1,255}$/;
const domain = /^[a-z0-9]+(?:[.-][a-z0-9]+)+$/i;
const emailAddress = /^[^\s@<>"\x00-\x1f\x7f]+@([a-z0-9.-]+)$/i;

function invalid() {
  return new Error('Invalid Google credential');
}

function verifiedGoogleEmail({ email, email_verified, hd }) {
  if (email_verified !== true || typeof email !== 'string' || email.length > 254) throw invalid();
  const match = emailAddress.exec(email);
  if (!match || !domain.test(match[1])) throw invalid();

  // Google's verification is authoritative for Gmail and managed Workspace accounts.
  const gmail = match[1].toLowerCase() === 'gmail.com';
  const workspace = typeof hd === 'string' && hd.length <= 253 && domain.test(hd);
  if (!gmail && !workspace) throw invalid();
  return email.toLowerCase();
}

export function createGoogleVerifier({
  clientId,
  fetchKeys = globalThis.fetch,
  now = () => Date.now(),
  keyResolver,
} = {}) {
  if (typeof clientId !== 'string' || !clientId || clientId.length > 255 || /\s/.test(clientId)) {
    throw new TypeError('Configure a Google OAuth client ID');
  }
  const keys = keyResolver ?? (fetchKeys === globalThis.fetch ? googleKeys
    : createRemoteJWKSet(jwksUrl, { ...jwksOptions, [customFetch]: fetchKeys }));

  return async function verifyGoogle(credential) {
    if (typeof credential !== 'string' || credential.length > 16_384
      || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(credential)) throw invalid();

    try {
      const { payload, protectedHeader } = await jwtVerify(credential, keys, {
        algorithms: ['RS256'],
        issuer,
        audience: clientId,
        currentDate: new Date(now()),
        maxTokenAge,
        clockTolerance,
        requiredClaims: ['exp', 'sub', 'email', 'email_verified', 'nonce'],
      });

      const { sub, aud, azp, iat, exp, nbf, nonce } = payload;
      if (typeof protectedHeader.kid !== 'string' || !opaqueId.test(protectedHeader.kid)
        || (protectedHeader.typ !== undefined && protectedHeader.typ.toLowerCase() !== 'jwt')
        || aud !== clientId || (azp !== undefined && azp !== clientId)
        || typeof sub !== 'string' || !opaqueId.test(sub)
        || typeof nonce !== 'string' || !opaqueId.test(nonce)) throw invalid();

      if (!Number.isSafeInteger(iat) || iat < 0 || !Number.isSafeInteger(exp)
        || exp <= now() / 1000 || exp <= iat || exp - iat > maxTokenAge + clockTolerance
        || (nbf !== undefined && (!Number.isSafeInteger(nbf) || nbf < 0 || nbf >= exp))) throw invalid();

      const email = verifiedGoogleEmail(payload);
      const name = typeof payload.name === 'string'
        ? payload.name.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 120) || email : email;
      return { subject: sub, email, name, nonce };
    } catch {
      // JOSE failures can carry signed claims. Keep the outward error free of token data.
      throw invalid();
    }
  };
}
