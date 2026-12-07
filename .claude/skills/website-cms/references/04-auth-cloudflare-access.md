# 04 — Editor authentication with Cloudflare Access

Template: `templates/worker/cms-auth.ts` (production code, unchanged apart from comments).

## Model

- Cloudflare Access (Zero Trust free plan, up to 50 users) sits in front of `/admin` and
  `/api/admin` and sends the owner an email one-time PIN. The site stores no passwords.
- Access adds the header `Cf-Access-Jwt-Assertion`. **The Worker verifies it itself on
  every admin request**, because Access only protects the hostnames and paths you configured.
  `*.workers.dev`, preview URLs or a new `app.` host would otherwise be open.
- Every allowlisted editor has the same rights (edit, publish, rollback, backup). Add roles
  only if the user asks for them.

## Verifier rules (all are required; each one closed a real gap)

1. Configuration present: `ACCESS_TEAM_DOMAIN` (must match
   `https://<team>.cloudflareaccess.com`), `ACCESS_AUD` (≤256), and at least one allowlist
   (`ACCESS_ALLOWED_EMAILS`, `ACCESS_ALLOWED_SUBJECTS`, `ACCESS_ALLOWED_SERVICE_TOKENS`).
   If any is missing, return `null`, which gives 401.
2. Token ≤ 16 KB, exactly 3 base64url segments, header `alg: RS256`, a `kid`, no `crit`,
   `typ` absent or `JWT`.
3. Claims: `iss` equals the issuer exactly, `aud` (string or array) includes the AUD, `exp` in
   the future, `nbf` not in the future.
4. Identity: `sub` 1–256 chars and (`sub` in subjects **or** `email` (lowercased) in emails).
   Service tokens: `sub === ''`, `type === 'app'`, and `common_name` in the service-token
   allowlist, giving identity `service:<id>`.
5. Signature: verify with the JWKS key matching `kid`, fetched from
   `${issuer}/cdn-cgi/access/certs`. The fetch must:
   - use `redirect: 'manual'` (**not `'error'`**, see below) and reject non-OK responses
   - stream the body with a 64 KB cap and a 3 s timeout
   - accept only RSA keys of 2048–4096 bits with `e = AQAB`, no private parts, ≤16 keys
   - cache keys for 5 min per issuer; cache failures for 30 s; never refetch because of an
     unknown `kid` (that would let anyone trigger fetches)
6. Re-check `exp`/`nbf` **after** the async key fetch and verify. Initial validity does not
   mean the token is still valid when verification completes.
7. Catch everything and return `null`. Never log tokens or claims.

### The `redirect: 'error'` incident

Node accepts `fetch(url, {redirect: 'error'})`, but **workerd throws** ("error won't be
implemented at the edge"). The verifier caught the exception and denied everyone, so the real
owner got 401 although Access worked. Tests with an injected fetch did not catch it. Fix:
`redirect: 'manual'` plus the existing non-OK rejection. Lesson: run at least one proof
inside real workerd (`scripts/cms-access-native-proof` style) for any platform API call.

## Additional request guards in the route handler

- Decode the path with `decodeURIComponent` before matching admin prefixes. If decoding
  fails, treat the request as admin. Encoded slashes must not bypass the gate.
- For non-GET admin requests with an `Origin` header that differs from the request origin,
  return 403 `forbidden_origin`.
- For uploads, `Sec-Fetch-Site: cross-site` returns 403. The custom metadata header already
  blocks simple cross-site form posts.
- Authenticated `GET /admin` returns `null` from the handler, so the caller serves the app
  shell. All other methods on `/admin` return 405.

## Setup steps (owner, Cloudflare dashboard)

1. Zero Trust → Settings: note the **team domain** (`<team>.cloudflareaccess.com`). Enable
   the **One-time PIN** login method.
2. Access → Applications → Add → **Self-hosted**. Name it "<Site> CMS", session 24 h. Add
   hostnames/paths: `<domain>/admin`, `<domain>/api/admin`, plus the workers.dev host and any
   editor host. Policy: **Allow**, Include → Emails → the editor emails. No "Everyone".
3. Copy the application's **AUD tag** into `ACCESS_AUD` in `wrangler.toml` `[vars]`, then
   redeploy. A wrong AUD shows "Sign-in required" (fail closed).
4. If the dashboard refuses the workers.dev hostname: Workers → the Worker → Settings →
   Domains & Routes → workers.dev → *Enable Cloudflare Access*, and use that app's AUD.
5. Keep the emails in **both** Access policy and `ACCESS_ALLOWED_EMAILS` (two independent locks).

## Automated tests against production

Create an Access **service token** and allow it in the Access policy (Service Auth rule).
Add its Client ID (`<id>.access`) to `ACCESS_ALLOWED_SERVICE_TOKENS` **temporarily**. Send
`CF-Access-Client-Id`/`CF-Access-Client-Secret` from the test runner. Do not commit or print
the secret. Remove the allowlist entry after the run, and commit that removal.

## Editor-side session handling

- A 401 from any admin call switches the editor to a "Sign-in required" screen with Reload.
  It keeps the in-memory draft and the local unsaved copy.
- The editor stores no token. It uses `credentials: 'same-origin'` and `cache: 'no-store'`.
- Error text for 401: "Your session expired — sign in again in a new tab, then click Save
  again. Your changes are still here."
