// Contact form handler: checks the Cloudflare Turnstile token, then passes the
// enquiry on to Netlify Forms. Bots that skip the Turnstile check never reach
// Netlify Forms, because the Netlify form this forwards to ("contact-verified")
// is not named anywhere on the public page.

const NETLIFY_FORM_NAME = 'contact-verified';
const FIELDS = ['name', 'email', 'business', 'need', 'message', 'selections'];

// Cloudflare's published test secret. It accepts any token, so it is only
// ever used on deploy previews and local dev, never in production.
const TEST_SECRET = '1x0000000000000000000000000000000AA';

const redirect = (origin, path) =>
  new Response(null, { status: 303, headers: { Location: new URL(path, origin).toString() } });

export default async (request, context) => {
  if (request.method !== 'POST') {
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'POST' } });
  }

  const origin = new URL(request.url).origin;
  // Fall back to the test secret only where the deploy is known not to be
  // production. If the context can't be read, fail closed.
  const deployContext = context?.deploy?.context ?? process.env.CONTEXT;
  const isPreview = ['deploy-preview', 'branch-deploy', 'dev'].includes(deployContext);
  const secret = process.env.TURNSTILE_SECRET_KEY || (isPreview ? TEST_SECRET : '');

  if (!secret) {
    console.error('TURNSTILE_SECRET_KEY is not set; refusing form submissions.');
    return redirect(origin, '/?form=error#contact');
  }

  let data;
  try {
    data = await request.formData();
  } catch {
    return new Response('Bad request', { status: 400 });
  }

  // Honeypot: real people never see or fill this field
  if (data.get('bot-field')) {
    return redirect(origin, '/thanks/');
  }

  const token = data.get('cf-turnstile-response');
  if (!token) {
    return redirect(origin, '/?form=error#contact');
  }

  const verify = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    body: new URLSearchParams({
      secret,
      response: String(token),
      ...(context?.ip ? { remoteip: context.ip } : {}),
    }),
  })
    .then((res) => res.json())
    .catch(() => ({ success: false }));

  if (!verify.success) {
    console.warn('Turnstile check failed', verify['error-codes']);
    return redirect(origin, '/?form=error#contact');
  }

  // Passed: hand the enquiry to Netlify Forms
  const body = new URLSearchParams({ 'form-name': NETLIFY_FORM_NAME });
  for (const field of FIELDS) {
    const value = data.get(field);
    if (typeof value === 'string') body.append(field, value.slice(0, 5000));
  }

  const submit = await fetch(`${origin}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  }).catch(() => null);

  if (!submit || !submit.ok) {
    console.error('Netlify Forms rejected the submission', submit?.status);
    return redirect(origin, '/?form=error#contact');
  }

  return redirect(origin, '/thanks/');
};

export const config = { path: '/api/contact' };
