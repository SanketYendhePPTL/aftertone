const api = 'https://api.workos.com/user_management';
const magicAuthGrant = 'urn:workos:oauth:grant-type:magic-auth:code';
const expectedDeclines = new Set([400, 401, 403, 404, 409, 422, 429]);
const reportedCodes = new Set([
  'email_delivery_disabled', 'invalid_api_key', 'invalid_email', 'ip_address_required',
  'magic_auth_disabled', 'production_environment_requires_billing', 'registration_disabled',
  'signup_disabled', 'sign_up_disabled', 'unauthorized', 'user_not_found',
]);
const runtimeFetch = (...args) => globalThis.fetch(...args);

function settings(env) {
  const clientId = typeof env?.AFTERTONE_WORKOS_CLIENT_ID === 'string' ? env.AFTERTONE_WORKOS_CLIENT_ID.trim() : '';
  const apiKey = typeof env?.AFTERTONE_WORKOS_API_KEY === 'string' ? env.AFTERTONE_WORKOS_API_KEY.trim() : '';
  return /^client_[A-Za-z0-9_-]{12,160}$/.test(clientId)
    && /^sk_[A-Za-z0-9_-]{20,240}$/.test(apiKey) && !apiKey.startsWith('sk_test_')
    ? { clientId, apiKey } : null;
}

export function workosEmailConfigured(env) {
  return Boolean(settings(env));
}

function requestAddress(clientAddress) {
  return typeof clientAddress === 'string' && /^[\da-f:.]{3,45}$/i.test(clientAddress)
    ? { ip_address: clientAddress } : {};
}

async function post(fetchRequest, credentials, path, body, allowDeclined = false) {
  let response;
  try {
    response = await fetchRequest(`${api}/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${credentials.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      // Older Workers reject the 'error' mode. Never follow a redirect carrying the API key.
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    });
  } catch (error) {
    console.error('WorkOS email request failed', path, error?.name === 'TimeoutError' ? 'timeout' : 'transport');
    throw new Error('Managed email sign-in is unavailable.');
  }
  if (response.ok) {
    try { return await response.json(); }
    catch { console.error('WorkOS email response was invalid JSON', path); }
  } else if (allowDeclined && expectedDeclines.has(response.status)) {
    return null;
  } else {
    const details = await response.json().catch(() => null);
    const code = reportedCodes.has(details?.code) ? details.code : 'unclassified';
    console.error('WorkOS email request rejected', path, response.status, code);
  }
  throw new Error('Managed email sign-in is unavailable.');
}

export async function issueWorkosCode(env, { email, clientAddress }, fetchRequest = runtimeFetch) {
  const credentials = settings(env);
  if (!credentials) throw new Error('Managed email sign-in is unavailable.');
  const result = await post(fetchRequest, credentials, 'magic_auth', { email, ...requestAddress(clientAddress) });
  const expiresAt = Date.parse(result?.expires_at);
  if (result?.object !== 'magic_auth' || typeof result.email !== 'string' || result.email.toLowerCase() !== email
      || typeof result.code !== 'string' || !/^\d{6}$/.test(result.code) || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    console.error('WorkOS email returned an invalid challenge');
    throw new Error('Managed email sign-in is unavailable.');
  }
  const radarAttempt = typeof result.radar_auth_attempt_id === 'string'
    && /^radar_auth_attempt_[A-Za-z0-9]{1,128}$/.test(result.radar_auth_attempt_id) ? result.radar_auth_attempt_id : '';
  return { code: result.code, expiresAt, radarAttempt };
}

export async function verifyWorkosCode(env, { email, code, radarAttempt, clientAddress }, fetchRequest = runtimeFetch) {
  const credentials = settings(env);
  if (!credentials) return false;
  const result = await post(fetchRequest, credentials, 'authenticate', {
    client_id: credentials.clientId,
    client_secret: credentials.apiKey,
    grant_type: magicAuthGrant,
    email, code,
    ...requestAddress(clientAddress),
    ...(radarAttempt ? { radar_auth_attempt_id: radarAttempt } : {}),
  }, true);
  return typeof result?.user?.email === 'string' && result.user.email.toLowerCase() === email
    && result.user.email_verified === true && typeof result.access_token === 'string' && result.access_token.length > 0
    && !result.impersonator
    // The type is optional for this grant. If declared, it must match the requested Magic Auth grant.
    && (result.authentication_method === undefined || result.authentication_method === 'MagicAuth');
}
