import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'tsx/esm/api';
register();

// The JWT and key are generated here, in memory only, like Cloudflare Access would sign them. The Worker keeps the
// fetch function it starts with for downloading Access keys, so the stand-in key service is installed before import.
const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = { ...await crypto.subtle.exportKey('jwk', keys.publicKey), kid: 'shell-fixture', alg: 'RS256', use: 'sig' };
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => String(input) === 'https://shell.cloudflareaccess.com/cdn-cgi/access/certs'
  ? new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'Content-Type': 'application/json' } }) : realFetch(input, init);
const { default: worker } = await import('../worker/index.ts');
const { resetRatesForTests } = await import('../worker/exchange-rates.ts');
test.after(() => { globalThis.fetch = realFetch; resetRatesForTests(); });

const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
async function token() {
  const unsigned = `${encode({ alg: 'RS256', kid: jwk.kid })}.${encode({ iss: 'https://shell.cloudflareaccess.com', aud: ['shell-aud'], sub: 'shell-editor', email: 'editor@example.test', exp: Math.floor(Date.now() / 1000) + 120 })}`;
  return `${unsigned}.${Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(unsigned))).toString('base64url')}`;
}

test('the signed-in /admin editor page carries the same day\'s rates as public pages; without sign-in it stays closed', async () => {
  resetRatesForTests({ fetch: async () => new Response(JSON.stringify({ date: '2026-12-14', eur: { mad: 11.01, usd: 1.079 } })), now: () => 1_000_000 });
  const shell = '<!doctype html><html><body>Editor shell</body></html>';
  const env = { ACCESS_TEAM_DOMAIN: 'shell.cloudflareaccess.com', ACCESS_AUD: 'shell-aud', ACCESS_ALLOWED_SUBJECTS: 'shell-editor',
    ASSETS: { fetch: async request => new URL(request.url).pathname === '/index.html' ? new Response(shell, { headers: { 'Content-Type': 'text/html', ETag: '"x"' } }) : new Response(null, { status: 404 }) } };
  const editor = await worker.fetch(new Request('https://site.example/admin', { headers: { 'Cf-Access-Jwt-Assertion': await token() } }), env);
  assert.equal(editor.status, 200);
  assert.match(await editor.text(), /Editor shell<script id="fx-rates" type="application\/json">\{"date":"2026-12-14","mad":11.01,"usd":1.079\}<\/script>/);
  assert.equal(editor.headers.get('Cache-Control'), 'no-store');
  assert.equal(editor.headers.get('ETag'), null);
  assert.equal(editor.headers.get('X-Frame-Options'), 'DENY');
  assert.equal((await worker.fetch(new Request('https://site.example/admin'), env)).status, 401, 'no sign-in, no editor');
});
