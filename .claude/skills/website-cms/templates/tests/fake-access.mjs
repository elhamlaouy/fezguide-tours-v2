// A signed fake Cloudflare Access: real RS256 keys and JWKS, served through the verifier's injected fetch.
// Tests the real verification code path. It does NOT prove a real Access login works (say so in reports).
export const TEAM = 'test-team.cloudflareaccess.com';
export const ISSUER = `https://${TEAM}`;
export const AUD = 'a'.repeat(64);
export const OWNER = 'owner@example.com';

const b64url = bytes => Buffer.from(bytes).toString('base64url');
const enc = value => b64url(new TextEncoder().encode(JSON.stringify(value)));

export async function createFakeAccess() {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const kid = 'test-key';
  const jwks = { keys: [{ kty: 'RSA', n: jwk.n, e: jwk.e, kid, alg: 'RS256', use: 'sig' }] };
  let fetches = 0;
  const fetch = async (url, init) => {
    fetches++;
    if (url !== `${ISSUER}/cdn-cgi/access/certs` || init?.redirect !== 'manual') return new Response('no', { status: 404 });
    return new Response(JSON.stringify(jwks), { headers: { 'Content-Type': 'application/json' } });
  };
  async function token(claims = {}, header = {}) {
    const now = Math.floor(Date.now() / 1000);
    const head = enc({ alg: 'RS256', kid, typ: 'JWT', ...header });
    const body = enc({ iss: ISSUER, aud: [AUD], sub: 'owner-sub', email: OWNER, iat: now, exp: now + 300, ...claims });
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
    return `${head}.${body}.${b64url(new Uint8Array(signature))}`;
  }
  const env = { ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD, ACCESS_ALLOWED_EMAILS: OWNER };
  return { fetch, token, env, fetches: () => fetches };
}
