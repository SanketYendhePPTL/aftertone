const byId = (id) => document.getElementById(id);
const heading = byId('auth-heading');
const description = byId('auth-description');
const emailForm = byId('auth-email-form');
const codeForm = byId('auth-code-form');
const emailInput = byId('auth-email');
const codeInput = byId('auth-code');
const continueButton = byId('auth-continue');
const verifyButton = byId('auth-verify');
const resend = byId('auth-resend');
const change = byId('auth-change');
const status = byId('auth-status');
const retry = byId('auth-retry');
const authSwitch = byId('auth-switch');
const alternative = byId('auth-alternative');
const googleButton = byId('google-signin');
const googleStatus = byId('auth-google-status');
const open = byId('auth-open');
const signup = location.pathname.replace(/\/+$/, '') === '/account/signup';

const initialTitle = signup ? 'Create your Aftertone account' : 'Sign in to Aftertone';
const initialDescription = signup ? 'Verify your email to set up your music library.' : 'Enter your email to open your music library.';
let emailEnabled = false;
let googleAvailable = false;
let step = 'email';
let request = '';
let pendingEmail = '';

if (signup) {
  document.title = 'Sign up · Aftertone';
  byId('auth-switch-copy').textContent = 'Already have an account?';
  const link = byId('auth-switch-link');
  link.href = '/account/signin';
  link.textContent = 'Sign in';
  open.href = '/account/signup';
}

function announce(message, state = '', canRetry = false) {
  status.textContent = message;
  status.dataset.state = state;
  status.hidden = !message;
  retry.hidden = !canRetry;
}

function updateControls() {
  const busy = Boolean(request);
  const hasChallenge = emailEnabled && Boolean(pendingEmail);
  emailForm.setAttribute('aria-busy', String(request === 'send'));
  codeForm.setAttribute('aria-busy', String(step === 'code' && (request === 'send' || request === 'verify')));
  continueButton.disabled = !emailEnabled || busy;
  emailInput.readOnly = busy;
  verifyButton.disabled = !hasChallenge || busy;
  codeInput.readOnly = busy;
  resend.disabled = !hasChallenge || busy;
  change.disabled = busy;
  googleButton.inert = busy;
  alternative.hidden = !googleAvailable || step === 'code';
}

function showStep(next) {
  step = next;
  const enteringCode = next === 'code';
  emailForm.hidden = enteringCode;
  codeForm.hidden = !enteringCode;
  authSwitch.hidden = enteringCode;
  heading.textContent = enteringCode ? 'Check your email' : initialTitle;
  description.textContent = enteringCode
    ? 'If the address has access, you’ll receive a 6-digit sign-in code.' : initialDescription;
  updateControls();
}

async function authRequest(path, body) {
  const options = {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  };
  if (body) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const response = await fetch(path, options);
  const data = response.ok ? await response.json().catch(() => null) : null;
  return { status: response.status, ok: response.ok, data };
}

async function sendCode(address, resending = false) {
  if (!emailEnabled || request || !address) return;
  let sent = false;
  request = 'send';
  updateControls();
  announce(resending ? 'Requesting another code…' : 'Requesting your code…');
  try {
    const result = await authRequest('/api/auth/email/start', { email: address });
    if (result.ok && result.data?.sent === true) {
      sent = true;
      pendingEmail = address;
      codeInput.value = '';
      codeInput.removeAttribute('aria-invalid');
      showStep('code');
      announce(resending ? 'A new code was requested.' : '');
    } else if (result.status === 429) {
      announce('Please wait a little before requesting another code.', 'error');
    } else if (!resending && result.status === 400) {
      emailInput.setAttribute('aria-invalid', 'true');
      announce('Check your email address and try again.', 'error');
    } else {
      announce('Aftertone couldn’t request a code right now. Try again.', 'error');
    }
  } catch {
    announce('Aftertone couldn’t connect to request a code. Try again.', 'error');
  } finally {
    request = '';
    updateControls();
    if (sent) codeInput.focus();
  }
}

async function verifyCode(code) {
  if (!emailEnabled || !pendingEmail || request || !/^\d{6}$/.test(code)) return;
  request = 'verify';
  updateControls();
  announce('Verifying your code…');
  try {
    const result = await authRequest('/api/auth/email/verify', { code });
    if (result.ok && result.data?.signedIn === true) {
      announce('Signed in. Opening Aftertone…');
      location.replace('/');
      return;
    }
    if (result.status === 429) {
      announce('Too many attempts. Wait a little, then try again.', 'error');
    } else if ([400, 401, 410].includes(result.status)) {
      codeInput.setAttribute('aria-invalid', 'true');
      announce('That code didn’t work. Check it or request another code.', 'error');
      codeInput.focus();
    } else {
      announce('Aftertone couldn’t verify your code. Try again.', 'error');
    }
  } catch {
    announce('Aftertone couldn’t connect to verify your code. Try again.', 'error');
  } finally {
    request = '';
    updateControls();
  }
}

function loadGoogle() {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timeout);
      script.remove();
      reject(new Error('Google Identity Services did not load.'));
    };
    const timeout = setTimeout(fail, 12000);
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.referrerPolicy = 'strict-origin-when-cross-origin';
    script.addEventListener('error', fail, { once: true });
    script.addEventListener('load', () => {
      clearTimeout(timeout);
      const identity = globalThis.google?.accounts?.id;
      if (identity?.initialize && identity?.renderButton) resolve(identity);
      else fail();
    }, { once: true });
    document.head.append(script);
  });
}

async function verifyGoogle({ credential } = {}) {
  if (!googleAvailable || step !== 'email' || request || typeof credential !== 'string' || !credential) return;
  request = 'google';
  updateControls();
  announce('Signing in with Google…');
  try {
    const result = await authRequest('/api/auth/google', { credential });
    if (result.ok) {
      announce('Signed in. Opening Aftertone…');
      location.replace('/');
      return;
    }
    if (result.status === 403) announce('This Google Account doesn’t have access to Aftertone.', 'error', true);
    else announce('Google sign-in couldn’t be verified.', 'error', true);
  } catch {
    announce('Aftertone couldn’t connect to verify Google sign-in.', 'error', true);
  }
  googleAvailable = false;
  request = '';
  updateControls();
  retry.focus();
}

async function configureGoogle({ clientId, nonce }) {
  if (window.top !== window) {
    open.hidden = false;
    googleAvailable = true;
    updateControls();
    return;
  }
  const availableWidth = Math.min(340, emailForm.clientWidth);
  try {
    const identity = await loadGoogle();
    identity.initialize({ client_id: clientId, nonce, ux_mode: 'popup', auto_select: false, callback: verifyGoogle });
    googleAvailable = true;
    updateControls();
    googleButton.hidden = false;
    identity.renderButton(googleButton, {
      type: 'standard', theme: 'outline_dark', size: 'large', text: signup ? 'signup_with' : 'signin_with',
      shape: 'pill', width: String(googleButton.clientWidth || availableWidth),
    });
  } catch {
    googleAvailable = true;
    googleButton.hidden = true;
    googleStatus.textContent = 'Google sign-in could not load. Refresh to try again.';
    googleStatus.hidden = false;
    updateControls();
  }
}

async function configure() {
  announce('Checking sign-in options…', 'busy');
  try {
    const result = await authRequest('/api/auth/config');
    if (!result.ok || !result.data) {
      announce('Aftertone couldn’t load its sign-in options.', 'error', true);
      return;
    }
    const config = result.data;
    if (config.signedIn === true) {
      location.replace('/');
      return;
    }
    emailEnabled = config.emailEnabled === true;
    const googleEnabled = config.googleEnabled === true && typeof config.clientId === 'string' && config.clientId.trim()
      && typeof config.nonce === 'string' && config.nonce.trim();
    updateControls();
    if (!emailEnabled) announce('Email codes are currently unavailable. You can continue with Google.');
    else announce('');
    if (googleEnabled) await configureGoogle(config);
  } catch {
    announce('Aftertone couldn’t connect to load sign-in.', 'error', true);
  }
}

emailForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (step === 'email' && emailInput.reportValidity()) sendCode(emailInput.value.trim());
});
codeForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (step === 'code' && codeInput.reportValidity()) verifyCode(codeInput.value);
});
emailInput.addEventListener('input', () => emailInput.removeAttribute('aria-invalid'));
codeInput.addEventListener('input', () => {
  codeInput.value = codeInput.value.replace(/[^0-9]/g, '').slice(0, 6);
  codeInput.removeAttribute('aria-invalid');
});
codeInput.addEventListener('paste', (event) => {
  const digits = event.clipboardData?.getData('text').replace(/[^0-9]/g, '');
  if (digits?.length !== 6) return;
  event.preventDefault();
  codeInput.value = digits;
  codeInput.removeAttribute('aria-invalid');
});
resend.addEventListener('click', () => sendCode(pendingEmail, true));
change.addEventListener('click', () => {
  pendingEmail = '';
  codeInput.value = '';
  showStep('email');
  announce('');
  emailInput.focus();
});
retry.addEventListener('click', () => location.reload());
showStep('email');
configure();
