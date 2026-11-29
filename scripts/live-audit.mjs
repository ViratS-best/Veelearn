#!/usr/bin/env node
/**
 * live-audit.mjs — read-only vulnerability probe for the DEPLOYED Veelearn stack.
 *
 *   node scripts/live-audit.mjs                     # default: api.veelearn.org + veelearn.org
 *   node scripts/live-audit.mjs --api https://... --site https://...
 *
 * Safety: every request is a GET or a login/reset attempt with throwaway data. It never
 * writes a record, never changes state, never uses a real password. Login throttling is
 * probed with a non-existent address so no real account can be locked, and it runs last
 * so a 429 on this machine's IP cannot poison the earlier checks.
 */
const argOf = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const API = argOf('--api', 'https://api.veelearn.org').replace(/\/+$/, '');
const SITE = argOf('--site', 'https://veelearn.org').replace(/\/+$/, '');

let pass = 0;
const findings = [];
const notes = [];

function ok(name, detail) {
  pass++;
  console.log(`  ok   ${name}${detail ? '  — ' + detail : ''}`);
}
function bad(sev, name, detail) {
  findings.push({ sev, name, detail });
  console.log(`  ${sev === 'CRIT' ? 'CRIT' : sev === 'HIGH' ? 'HIGH' : 'MED '} ${name}  — ${detail}`);
}
function note(name, detail) {
  notes.push({ name, detail });
  console.log(`  note ${name}  — ${detail}`);
}

async function req(url, opts = {}) {
  const started = Date.now();
  const res = await fetch(url, {
    redirect: 'manual',
    signal: AbortSignal.timeout(opts.timeout || 20000),
    ...opts,
  });
  let body = '';
  try {
    body = await res.text();
  } catch {}
  return { res, body, ms: Date.now() - started, headers: res.headers };
}

const j = (s) => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
const keysDeep = (v, out = [], depth = 0) => {
  if (depth > 4 || !v || typeof v !== 'object') return out;
  for (const [k, val] of Object.entries(v)) {
    out.push(k);
    if (Array.isArray(val)) {
      if (val[0]) keysDeep(val[0], out, depth + 1);
    } else keysDeep(val, out, depth + 1);
  }
  return out;
};

/* ---------------------------------------------------------------- A. headers */
async function transportHeaders() {
  console.log('\nA. Transport & security headers');
  for (const [label, url] of [
    ['API', `${API}/api/health`],
    ['site', `${SITE}/`],
  ]) {
    const { headers, res } = await req(url);
    const h = (n) => headers.get(n);
    if (h('strict-transport-security')) ok(`${label}: HSTS`, h('strict-transport-security'));
    else bad('MED', `${label}: no HSTS`, 'a downgrade to http:// is not refused');
    if (h('x-content-type-options')) ok(`${label}: nosniff`, h('x-content-type-options'));
    else bad('LOW', `${label}: no X-Content-Type-Options`, 'MIME sniffing allowed');
    if (h('x-frame-options') || (h('content-security-policy') || '').includes('frame-ancestors'))
      ok(`${label}: clickjacking blocked`);
    else bad('MED', `${label}: no X-Frame-Options / frame-ancestors`, 'page can be framed');
    if (label === 'site') {
      if (h('content-security-policy')) ok('site: CSP', h('content-security-policy').slice(0, 70) + '…');
      else bad('MED', 'site: no CSP', 'no defence-in-depth against injected script');
    }
    if (h('x-powered-by')) bad('LOW', `${label}: X-Powered-By`, h('x-powered-by'));
    else ok(`${label}: no X-Powered-By`);
    note(`${label}: HTTP ${res.status}, server=${h('server') || 'n/a'}`);
  }
}

/* ------------------------------------------------------------------- B. CORS */
async function cors() {
  console.log('\nB. CORS origin handling');
  const probes = [
    ['hostile', 'https://evil.example'],
    ['github.io', 'https://attacker.github.io'],
    ['lookalike', 'https://veelearn.org.evil.example'],
    ['real', 'https://veelearn.org'],
  ];
  for (const [label, origin] of probes) {
    const { headers } = await req(`${API}/api/health`, { headers: { Origin: origin } });
    const acao = headers.get('access-control-allow-origin');
    const creds = headers.get('access-control-allow-credentials');
    const allowed = acao === origin || acao === '*';
    if (label === 'real') {
      if (allowed) ok('real origin allowed', acao);
      else note('real origin', `not reflected (${acao || 'none'}) — frontend calls may fail`);
    } else if (allowed) {
      bad('HIGH', `CORS reflects ${label} origin`, `${origin} → ACAO ${acao}${creds ? ' with credentials' : ''}`);
    } else ok(`${label} origin refused`);
  }
  const pre = await req(`${API}/api/health`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://evil.example',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  const pacao = pre.headers.get('access-control-allow-origin');
  if (pacao === 'https://evil.example') bad('HIGH', 'preflight reflects hostile origin', pacao);
  else ok('preflight refuses hostile origin', pacao || 'no ACAO');
}

/* ---------------------------------------------------------- C. auth surface */
async function authSurface() {
  console.log('\nC. Authentication surface');
  const me = await req(`${API}/api/users/me`);
  if (me.res.status === 401 || me.res.status === 403) ok('GET /api/users/me rejects anonymous', me.res.status);
  else bad('HIGH', 'GET /api/users/me answers anonymously', `HTTP ${me.res.status}`);
  if (/at \/|node_modules|\bTypeError\b|\bReferenceError\b|\bpg\b:/i.test(me.body))
    bad('HIGH', 'error body leaks internals', me.body.slice(0, 120));
  else ok('no stack/path leakage in auth error');

  // nested-object body: pre-fix code threw a TypeError inside the XSS walker
  const nested = await req(`${API}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: { a: 1 }, password: { b: 2 } }),
  });
  if (nested.res.status >= 500) bad('MED', 'nested JSON body → 5xx', `HTTP ${nested.res.status}`);
  else ok('nested JSON body handled', `HTTP ${nested.res.status}`);

  const malformed = await req(`${API}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"email":',
  });
  if (malformed.res.status >= 500) bad('MED', 'malformed JSON → 5xx', `HTTP ${malformed.res.status}`);
  else ok('malformed JSON handled', `HTTP ${malformed.res.status}`);

  // does the deployed frontend still put a bearer token in localStorage?
  const js = await req(`${SITE}/script.js`);
  if (js.res.status === 200) {
    if (/localStorage\.setItem\(\s*["'](?:token|authToken)["']/.test(js.body))
      bad('HIGH', 'deployed script.js stores a token in localStorage', 'any XSS can read the session token');
    else ok('deployed script.js does not persist a token');
    if (/credentials:\s*["']include["']/.test(js.body)) ok('deployed script.js sends cookies');
    else bad('MED', 'deployed script.js never sets credentials:include', 'cookie session would not travel');
  } else note('script.js', `HTTP ${js.res.status}`);

  const loginBad = await req(`${API}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'nobody-' + Date.now() + '@example.invalid', password: 'x' }),
  });
  const lb = j(loginBad.body);
  if (lb && lb.token) bad('CRIT', 'login returns a bearer token in the body', 'H-2 not deployed');
  else ok('login does not hand back a token for a bad credential');
  note('bad-login response', `HTTP ${loginBad.res.status} ${String(loginBad.body).slice(0, 100)}`);
  const sc = loginBad.headers.get('set-cookie');
  if (sc) {
    const flags = ['HttpOnly', 'Secure', 'SameSite'].filter((f) => new RegExp(f, 'i').test(sc));
    note('set-cookie flags', flags.join('/') || 'none present');
    if (!/HttpOnly/i.test(sc)) bad('HIGH', 'session cookie without HttpOnly', sc.slice(0, 80));
    else ok('session cookie is HttpOnly');
  }
}

/* --------------------------------------------------------- D. data exposure */
async function dataExposure() {
  console.log('\nD. Data exposure (anonymous reads)');
  const search = await req(`${API}/api/search?q=a`);
  if (search.res.status === 200) {
    if (/creator_email/i.test(search.body)) bad('MED', '/api/search exposes creator_email', 'account addresses to anonymous callers');
    else ok('/api/search hides creator_email');
    if (/"email"\s*:/i.test(search.body)) bad('HIGH', '/api/search returns an email field', String(search.body).slice(0, 100));
    else ok('/api/search returns no email field');
  } else note('/api/search', `HTTP ${search.res.status}`);

  const sims = await req(`${API}/api/simulators?limit=3`);
  if (sims.res.status === 200) {
    const body = sims.body;
    if (/creator_email/i.test(body)) bad('MED', '/api/simulators exposes creator_email', 'creator account addresses');
    else ok('/api/simulators hides creator_email');
    const parsed = j(body);
    const rows = parsed?.data?.simulators || parsed?.data || parsed?.simulators || [];
    const first = Array.isArray(rows) ? rows[0] : null;
    if (first) {
      const priv = (Array.isArray(rows) ? rows : []).filter((r) => r.is_public === 0 || r.is_public === false);
      if (priv.length) bad('MED', 'simulator list returns private rows', `${priv.length} of the sample are not public`);
      else ok('simulator list holds only public rows');
      note('simulator row fields', Object.keys(first).slice(0, 14).join(','));
    }
  } else note('/api/simulators', `HTTP ${sims.res.status}`);

  const qb = await req(`${API}/api/question-bank/search?q=fraction`);
  if (qb.res.status === 200) {
    const body = qb.body;
    if (/"(answer|answer_key|correct_index|correct_option)"\s*:/i.test(body))
      bad('CRIT', 'question bank search leaks answer keys', 'grading key readable before answering');
    else ok('question bank search withholds answers');
  } else note('/api/question-bank/search', `HTTP ${qb.res.status}`);

  const courses = await req(`${API}/api/courses?limit=2`);
  if (courses.res.status === 200) {
    if (/"creator_email"/i.test(courses.body)) bad('MED', '/api/courses exposes creator_email', 'anonymous course list');
    else ok('/api/courses hides creator_email');
  } else note('/api/courses', `HTTP ${courses.res.status}`);

  const health = await req(`${API}/api/health`);
  if (/"pool"\s*:/.test(health.body)) note('/api/health publishes pool internals', health.body.slice(0, 120));
}

/* ------------------------------------------------------ E. private resources */
async function privateAccess() {
  console.log('\nE. Access control on non-public records');
  // a private simulator should not be readable anonymously
  const list = await req(`${API}/api/simulators?limit=20`);
  const parsed = j(list.body);
  const rows = parsed?.data?.simulators || parsed?.data || parsed?.simulators || [];
  const priv = (Array.isArray(rows) ? rows : []).find(
    (r) => r.id && (r.is_public === 0 || r.is_public === false)
  );
  const target = priv ? priv.id : 1;
  const one = await req(`${API}/api/simulators/${target}`);
  if (one.res.status === 200 && priv) bad('HIGH', `private simulator #${target} readable anonymously`, 'draft content exposed');
  else ok(`simulator #${target} access controlled`, `HTTP ${one.res.status}`);

  for (const [label, path] of [
    ['admin pending queue', '/api/admin/courses/pending'],
    ['user directory', '/api/users'],
    ['all-courses admin view', '/api/courses/all?limit=1'],
  ]) {
    const r = await req(`${API}${path}`);
    if (r.res.status === 200) {
      const body = j(r.body);
      const hasRows = Array.isArray(body?.data) ? body.data.length > 0 : false;
      if (hasRows) bad('CRIT', `${label} answers anonymously with data`, `GET ${path} → 200`);
      else note(`${label} answers 200 with an empty set`, `GET ${path}`);
    } else ok(`${label} refused`, `HTTP ${r.res.status}`);
  }
}

/* ------------------------------------------------- F. static asset exposure */
async function staticExposure() {
  console.log('\nF. Static asset and source exposure');
  const paths = [
    '/.env',
    '/.env.local',
    '/.git/config',
    '/AGENTS.md',
    '/veelearn-backend/.env',
    '/node_modules/',
    '/package.json',
    '/.env.seo',
  ];
  // GitHub Pages answers every missing path with its own 404 document, so a positive
  // must be a 2xx that is NOT that document. Treating any body as served is how a
  // scanner invents leaks.
  const isNotFoundDoc = (body) => /Page not found/i.test(body) && /GitHub Pages/i.test(body);
  for (const p of paths) {
    const r = await req(`${SITE}${p}`);
    const served = r.res.status >= 200 && r.res.status < 300 && !isNotFoundDoc(r.body) && r.body.length > 0;
    const looksSecret =
      served &&
      (p.includes('.env') || p.endsWith('.json')) &&
      /^[A-Z0-9_]+=/m.test(r.body);
    if (looksSecret) bad('CRIT', `secret file served: ${p}`, `${r.body.length} bytes of env content`);
    else if (served && p === '/.git/config') bad('CRIT', 'git metadata served', `${SITE}/.git/config`);
    else if (served) note(`${p} is reachable`, `HTTP 200, ${r.body.length} bytes`);
    else ok(`${p} not served`, `HTTP ${r.res.status}`);
  }
}

/* -------------------------------------------------- G. throttling (last) */
async function throttling() {
  console.log('\nG. Abuse throttling (throwaway address, runs last)');
  const email = `probe-${Date.now()}@example.invalid`;
  let firstLimit = null;
  let limited = 0;
  for (let i = 1; i <= 12; i++) {
    const r = await req(`${API}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'wrong-' + i }),
    });
    if (r.res.status === 429 && !firstLimit) firstLimit = i;
    if (r.res.status === 429) limited++;
  }
  if (firstLimit) {
    ok('login is throttled', `429 from attempt #${firstLimit}`);
    const r = await req(`${API}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'x' }),
    });
    const ra = r.headers.get('retry-after') || r.headers.get('ratelimit-reset');
    note('429 advertises a reset', ra ? String(ra) : 'no Retry-After / RateLimit headers');
  } else {
    bad('HIGH', 'login accepts 12 unthrottled attempts', 'no 429 across 12 rapid failures — password guessing is unthrottled');
  }

  const reset = [];
  for (let i = 0; i < 4; i++) {
    const r = await req(`${API}/api/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `probe-${Date.now()}-${i}@example.invalid` }),
    });
    reset.push(r.res.status);
  }
  if (reset.includes(429)) ok('password reset is throttled', reset.join(','));
  else bad('MED', 'password reset is unthrottled', `4 requests → ${reset.join(',')} (email-send abuse / code guessing)`);
}

/* ------------------------------------------------------------------- run */
(async () => {
  console.log(`Veelearn live audit — ${new Date().toISOString()}`);
  console.log(`API  ${API}\nSITE ${SITE}`);
  const steps = [
    transportHeaders,
    cors,
    authSurface,
    dataExposure,
    privateAccess,
    staticExposure,
    throttling,
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (err) {
      bad('MED', `${step.name} aborted`, err.message);
    }
  }
  console.log('\n──────── summary ────────');
  console.log(`${pass} checks passed, ${findings.length} findings, ${notes.length} notes`);
  for (const f of findings.sort((a, b) => (a.sev === b.sev ? 0 : a.sev === 'CRIT' ? -1 : 1)))
    console.log(`  [${f.sev}] ${f.name} — ${f.detail}`);
  process.exitCode = findings.some((f) => f.sev === 'CRIT' || f.sev === 'HIGH') ? 1 : 0;
})();
