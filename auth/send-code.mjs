const resendUrl = 'https://api.resend.com/emails';
const subject = 'Your Aftertone sign-in code';
const mailbox = /^([a-z0-9.!#$%&'*+/=?^_{|}~-]{1,64})@([a-z0-9.-]+)$/i;
const domainLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const friendlyFrom = /^[\p{L}\p{N} .&'’_-]{1,80} <([^<>]+)>$/u;
const resendKey = /^re_[A-Za-z0-9_-]{12,200}$/;
const opaqueKey = /^[A-Za-z0-9_-]{16,128}$/;

function emailDomain(email) {
  if (typeof email !== 'string' || email.length > 254) return '';
  const match = mailbox.exec(email);
  if (!match) return '';
  const [, local, domain] = match;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return '';
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every(label => domainLabel.test(label))) return '';
  return domain.toLowerCase();
}

function deliverySettings(env) {
  const key = typeof env?.AFTERTONE_RESEND_API_KEY === 'string' ? env.AFTERTONE_RESEND_API_KEY.trim() : '';
  const from = typeof env?.AFTERTONE_EMAIL_FROM === 'string' ? env.AFTERTONE_EMAIL_FROM.trim() : '';
  const address = friendlyFrom.exec(from)?.[1] ?? from;
  const domain = emailDomain(address);
  if (!resendKey.test(key) || !domain || domain === 'resend.dev' || domain.endsWith('.resend.dev')) return null;
  return { key, from };
}

export function resendConfigured(env) {
  return Boolean(deliverySettings(env));
}

export function isDeliveryEmail(email) {
  return Boolean(emailDomain(email));
}

function message(code) {
  return {
    text: `Your Aftertone sign-in code is:\n\n${code}\n\nEnter this code in Aftertone to continue.\nIf you didn’t request this code, you can ignore this email.`,
    html: `<!doctype html>
      <html lang="en"><head><meta charset="utf-8"><title>${subject}</title></head>
      <body style="margin:0;background:#f1efeb;padding:24px 12px">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
          <tr><td align="center">
            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:460px;background:#17222f;color:#f5ead9;border-radius:14px">
              <tr><td align="center" style="padding:35px 22px;font-family:Arial,sans-serif">
                <p style="margin:0 0 12px;color:#e6bd86;font-size:16px;font-weight:bold">Aftertone</p>
                <h1 style="margin:0 0 18px;font-size:24px;line-height:1.25">Your sign-in code</h1>
                <p style="margin:0 0 19px;color:#f6d2a2;font:700 32px/1.2 monospace;letter-spacing:5px">${code}</p>
                <p style="margin:0 0 9px;line-height:1.45">Enter this code in Aftertone to continue.</p>
                <p style="margin:0;color:#d5d0c9;font-size:14px;line-height:1.45">If you didn’t request this code, you can ignore this email.</p>
              </td></tr>
            </table>
          </td></tr>
        </table>
      </body></html>`,
  };
}

export async function sendCode(env, { email, code, idempotencyKey } = {}, { fetchRequest = globalThis.fetch } = {}) {
  const delivery = deliverySettings(env);
  const requestKey = idempotencyKey ?? crypto.randomUUID();
  if (!delivery || !emailDomain(email) || typeof code !== 'string' || !/^\d{6}$/.test(code)
    || typeof requestKey !== 'string' || !opaqueKey.test(requestKey)) throw new Error('Email delivery is unavailable.');

  try {
    const response = await fetchRequest(resendUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization: `Bearer ${delivery.key}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `aftertone-otp/${requestKey}`,
      },
      body: JSON.stringify({ from: delivery.from, to: [email], subject, ...message(code) }),
    });
    if (response.ok) return;
  } catch {
    // Transport errors can carry request data, so surface only the generic failure.
  }
  throw new Error('Email delivery is unavailable.');
}
