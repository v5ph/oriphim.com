// Cloudflare Pages Function: POST /api/v
//
// Counts one page view. assets/visit.js sends the page's path, the domain of the site that
// linked to it and a device class; this adds the visitor's country from Cloudflare and stores
// the row through the database's log_visit function. No IP address, cookie or visitor id is
// stored or sent anywhere. The privacy section of /terms describes exactly this.
//
// The publishable key below is the same public key the site's pages already ship
// (assets/oriphim-supabase.js); log_visit can only add a row, never read one.

const SUPABASE_URL = 'https://kvcoyxofptmtaywdjbzo.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_wRWOcUBzB0u-4zlM2qCcTQ_IovLSH7Q';

const ALLOWED_ORIGINS = new Set(['https://oriphim.com', 'https://www.oriphim.com']);
const BOTS = /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse|pingdom|uptime|python|curl|wget|httpclient|axios|go-http|java\/|okhttp|node-fetch|scrapy|facebookexternalhit|embedly|whatsapp|telegram|slack|discord/i;
const DEVICES = new Set(['mobile', 'tablet', 'desktop']);

const done = () => new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });

export async function onRequestPost({ request, waitUntil }) {
  const origin = request.headers.get('Origin');
  if (origin && !ALLOWED_ORIGINS.has(origin)) return done();

  const ua = request.headers.get('User-Agent') || '';
  const purpose = request.headers.get('Sec-Purpose') || request.headers.get('Purpose') || '';
  if (!ua || BOTS.test(ua) || /prefetch|prerender/i.test(purpose)) return done();

  let body;
  try {
    const text = await request.text();
    if (text.length > 1000) return done();
    body = JSON.parse(text);
  } catch {
    return done();
  }

  const path = typeof body.p === 'string' ? body.p : '';
  if (!/^\/[A-Za-z0-9/_.~%-]{0,199}$/.test(path)) return done();
  const referrer = typeof body.r === 'string' && /^[a-z0-9.-]{1,100}$/.test(body.r) ? body.r : null;
  const device = DEVICES.has(body.d) ? body.d : null;
  const country = typeof request.cf?.country === 'string' ? request.cf.country : null;

  waitUntil(fetch(`${SUPABASE_URL}/rest/v1/rpc/log_visit`, {
    method: 'POST',
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_path: path, p_referrer: referrer, p_country: country, p_device: device })
  }).catch(() => {}));

  return done();
}

export function onRequest() {
  return new Response(null, { status: 405, headers: { Allow: 'POST' } });
}
