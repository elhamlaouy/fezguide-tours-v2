// Core contract tests. Run: node --import tsx --test --test-concurrency=1 tests/*.test.mjs
// Each block maps to a phase gate in SKILL.md. Add a test for every incident you fix (references/14).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createD1 } from './d1-sqlite.mjs';
import { createFakeAccess, OWNER } from './fake-access.mjs';
import { validateCmsDocument, isSafeCmsUrl } from '../src/cms/schema.ts';
import { createCmsSeed } from '../src/cms/seed.ts';
import { CmsStore } from '../worker/cms-store.ts';
import { createCmsHandler, publicCmsDocument } from '../worker/cms-routes.ts';
import { publicSeoResponse } from '../worker/seo.ts';
import worker from '../worker/index.ts';

const validate = value => validateCmsDocument(value, { parsedJson: true, sizeCheckedByCaller: true });
const clone = value => JSON.parse(JSON.stringify(value));
const ORIGIN = 'https://example.com';

// ---------------------------------------------------------------------------------------------- Phase 1
test('seed validates and the validator never rewrites it', () => {
  const seed = createCmsSeed();
  const before = JSON.stringify(seed);
  const result = validateCmsDocument(seed);
  assert.equal(result.valid, true, result.errors.join('\n'));
  assert.equal(JSON.stringify(seed), before);
});

test('validator rejects unknown fields, unsafe URLs, broken references and reserved slugs', () => {
  const cases = [
    d => { d.pages[0].html = '<script>'; },
    d => { d.navigation.push({ id: 'x', label: d.navigation[0].label, enabled: true, href: 'javascript:alert(1)' }); },
    d => { d.pages[0].sections[1].productIds.push('missing'); },
    d => { d.pages[1].slug = 'admin'; },
    d => { d.media[0].src = '/images/x.svg'; },
    d => { d.theme.colors.primary = 'red; background:url(x)'; },
    d => { d.pages[1].parentId = 'consultation'; d.pages[2].parentId = 'services'; },
  ];
  for (const mutate of cases) {
    const doc = clone(createCmsSeed());
    mutate(doc);
    assert.equal(validateCmsDocument(doc).valid, false, mutate.toString());
  }
  assert.equal(isSafeCmsUrl('//evil.example'), false);
  assert.equal(isSafeCmsUrl('/%2e%2e/admin'), false);
  assert.equal(isSafeCmsUrl('https://example.com/a'), true);
});

// ---------------------------------------------------------------------------------------------- Phase 2
test('store: drafts are private, stale writers get 409 with nothing changed, revisions are immutable', async () => {
  const db = createD1();
  const store = new CmsStore(db, validate);
  const draft = await store.saveDraft(createCmsSeed(), 0, OWNER);
  assert.equal(draft.version, 1);
  assert.equal(await store.readPublished(), null);
  const changesBefore = db.sqlite.prepare('SELECT total_changes() AS n').get().n;
  await assert.rejects(store.saveDraft(createCmsSeed(), 0, OWNER), { status: 409 });
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM cms_revisions').get().n, 1);
  assert.equal(db.sqlite.prepare('SELECT version FROM cms_documents').get().version, 1);
  assert.ok(db.sqlite.prepare('SELECT total_changes() AS n').get().n >= changesBefore);
  await store.publish(1, OWNER);
  assert.equal((await store.readPublished()).version, 2);
  assert.throws(() => db.sqlite.exec("UPDATE cms_revisions SET actor = 'x' WHERE version = 1"), /immutable/);
  assert.throws(() => db.sqlite.exec('DELETE FROM cms_revisions WHERE version = 2'), /immutable/);
  const rolled = await store.rollback(1, 2, OWNER);
  assert.equal(rolled.version, 3);
  assert.equal(db.sqlite.prepare('SELECT revision_count AS n FROM cms_revision_budget').get().n, 3);
});

// ---------------------------------------------------------------------------------------------- Phase 3 + 4
async function setup() {
  const access = await createFakeAccess();
  const db = createD1();
  const handler = createCmsHandler({ validateDocument: validate, access: { fetch: access.fetch } });
  const env = { ...access.env, CMS_DB: db };
  const call = async (path, { method = 'GET', body, token, headers = {} } = {}) => handler(new Request(`${ORIGIN}${path}`, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { 'Cf-Access-Jwt-Assertion': token } : {}), ...headers },
  }), env);
  return { access, db, env, call };
}

test('auth: anonymous, forged, expired, wrong-audience, unlisted and encoded-path requests are denied', async () => {
  const { access, call } = await setup();
  const good = await access.token();
  assert.equal((await call('/api/admin/content')).status, 401);
  assert.equal((await call('/api/%61dmin/content')).status, 401);
  assert.equal((await call('/api/admin/content', { token: good.slice(0, -4) + 'AAAA' })).status, 401);
  assert.equal((await call('/api/admin/content', { token: await access.token({ exp: 1 }) })).status, 401);
  assert.equal((await call('/api/admin/content', { token: await access.token({ aud: ['other'] }) })).status, 401);
  assert.equal((await call('/api/admin/content', { token: await access.token({ email: 'stranger@example.com' }) })).status, 401);
  assert.equal((await call('/api/admin/content', { token: good })).status, 200);
});

test('api: save -> publish -> public projection hides disabled content; cross-origin writes rejected', async () => {
  const { access, call } = await setup();
  const token = await access.token();
  const doc = clone(createCmsSeed());
  doc.pages[2].enabled = false; // hide the product page -> its product and every reference disappear publicly
  assert.equal((await call('/api/admin/content/draft', { method: 'PUT', token, body: { expectedVersion: 0, document: doc }, headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal((await call('/api/admin/content/draft', { method: 'PUT', token, body: { expectedVersion: 0, document: doc, extra: 1 } })).status, 400);
  assert.equal((await call('/api/admin/content/draft', { method: 'PUT', token, body: { expectedVersion: 0, document: doc } })).status, 200);
  assert.equal((await (await call('/api/cms/document')).json()).document, null, 'drafts are never public');
  assert.equal((await call('/api/admin/content/publish', { method: 'POST', token, body: { expectedVersion: 0 } })).status, 409);
  assert.equal((await call('/api/admin/content/publish', { method: 'POST', token, body: { expectedVersion: 1 } })).status, 200);
  const pub = (await (await call('/api/cms/document')).json()).document;
  const text = JSON.stringify(pub);
  assert.equal(pub.pages.some(p => p.id === 'consultation'), false);
  assert.equal(pub.products.length, 0);
  assert.equal(text.includes('"consultation"'), false, 'no dangling reference to hidden content');
  assert.equal(JSON.stringify(publicCmsDocument(doc)).includes('"consultation"'), false);
});

test('errors never echo internals', async () => {
  const { access, call } = await setup();
  const token = await access.token();
  const response = await call('/api/admin/content/draft', { method: 'PUT', token, body: { expectedVersion: 0, document: { secret: 'leak-me' } } });
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), { error: 'invalid_document' });
});

// ---------------------------------------------------------------------------------------------- Phase 6
test('seo: per-route head, real 404s, sitemap/robots/llms from the published document only', async () => {
  const { access, call, env } = await setup();
  const token = await access.token();
  await call('/api/admin/content/draft', { method: 'PUT', token, body: { expectedVersion: 0, document: createCmsSeed() } });
  await call('/api/admin/content/publish', { method: 'POST', token, body: { expectedVersion: 1 } });
  const shell = '<!doctype html><html lang="en"><head><title>Old</title><meta name="description" content="old"></head><body><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>';
  const seoEnv = { ...env, CANONICAL_ORIGIN: ORIGIN, ASSETS: { fetch: async () => new Response(shell, { headers: { 'Content-Type': 'text/html' } }) } };
  const get = path => publicSeoResponse(new Request(`${ORIGIN}${path}`, { headers: { Accept: 'text/html' } }), seoEnv);
  const page = await get('/services');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<title>Services \| Example Studio<\/title>/);
  assert.match(html, /<link rel="canonical" href="https:\/\/example.com\/services">/);
  assert.match(html, /hreflang="fr" href="https:\/\/example.com\/fr\/services"/);
  assert.match(html, /<div id="root"><header>/);
  assert.equal((html.match(/<h1>/g) ?? []).length, 1);
  assert.doesNotMatch(html, /<title>Old<\/title>/);
  assert.equal((await get('/no-such-page')).status, 404);
  assert.equal((await get('/consultation?lang=fr')).status, 308);
  const sitemap = await (await get('/sitemap.xml')).text();
  assert.match(sitemap, /<loc>https:\/\/example.com\/consultation<\/loc>/);
  assert.match(await (await get('/robots.txt')).text(), /Disallow: \/admin/);
});

test('worker: missing files are real 404s, never the app shell', async () => {
  const assets = { fetch: async request => new URL(request.url).pathname === '/index.html'
    ? new Response('<html><body><div id="root"></div></body></html>', { headers: { 'Content-Type': 'text/html' } })
    : new Response('nope', { status: 404 }) };
  const env = { ASSETS: assets };
  for (const path of ['/.env', '/wp-login.php', '/assets/old-chunk.js', '/images/missing.jpg']) {
    const response = await worker.fetch(new Request(`${ORIGIN}${path}`), env);
    assert.equal(response.status, 404, path);
  }
  const shell = await worker.fetch(new Request(`${ORIGIN}/about`, { headers: { Accept: 'text/html' } }), env);
  assert.equal(shell.status, 200, 'page routes get the shell while nothing is published');
  assert.ok(shell.headers.get('Content-Security-Policy'));
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/admin`), env)).status, 401, '/admin is gated even without D1');
});
