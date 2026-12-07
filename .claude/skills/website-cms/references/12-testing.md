# 12 — Testing strategy

Use `node:test` with `tsx` to import TypeScript directly, plus happy-dom for mounted React
tests and Playwright for e2e. Run `npm run build` with a `prebuild` of `tsc --noEmit && npm test`,
so a broken test blocks every build, including CI.

## Layer 1 — Unit and handler tests against real SQL (no Cloudflare needed)

Run the **actual migrations** on Node's built-in SQLite and wrap it in the D1 interface. A
batch becomes a real transaction:

```js
import { DatabaseSync } from 'node:sqlite';
function d1() {
  const sqlite = new DatabaseSync(':memory:');
  for (const f of readdirSync('migrations').sort()) sqlite.exec(readFileSync(`migrations/${f}`, 'utf8'));
  const stmt = (sql, values = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ success: true, results: sqlite.prepare(sql).all(...values) }),
    run: async () => { const r = sqlite.prepare(sql).run(...values); return { success: true, meta: { changes: Number(r.changes) } }; },
  });
  return { sqlite, prepare: stmt, async batch(list) {
    sqlite.exec('BEGIN IMMEDIATE');
    try { const out = []; for (const s of list) out.push(await s.run()); sqlite.exec('COMMIT'); return out; }
    catch (e) { sqlite.exec('ROLLBACK'); throw e; } } };
}
```
Caveat found in production: real D1 counts trigger side effects in `meta.changes`. Add one
test that uses `total_changes()` semantics so a `changes === 1` check fails locally too.

**Signed fake Access:** generate an RSA key pair with WebCrypto in the test. Sign JWTs with
chosen claims. Inject `fetch` into `createAccessVerifier({fetch, now})` to return the JWKS.
Cover: valid, forged signature, wrong kid, expired, nbf in the future, wrong issuer, wrong
audience, unlisted email, missing config, oversized token, `alg: none`/HS256, a JWKS
redirect (not followed), a JWKS failure (cached 30 s), an unknown kid (no refetch), and
expiry during the async verify.

Must-have tests:
- schema: every section type and variant; unknown fields; unsafe URLs (each bypass form);
  reference errors; cycles; reserved slugs; size limits; prototype-pollution keys; the seed
  is valid.
- store: CAS (a stale writer gets 409 with rows and pointers unchanged), publish/rollback
  pointers, rollback re-validates, the budget trigger (507), retention keeps exactly the right
  rows, the immutable-update trigger.
- **true concurrency:** three `worker_threads`, each with its own SQLite connection to one
  temp file, released together and racing for the last request-budget slot, the last CAS
  version and the last storage slot. Exactly one wins each race.
- routes: each method/status in the route table, exact-field bodies, content-type,
  encodings, streamed size limits, encoded-path bypass attempts, origin checks, generic
  errors (assert no document text or identity appears in error bodies), no console logging.
- projection: hidden page/product/post/review removed everywhere, cascaded through parents,
  media used only by hidden content dropped.
- media: each format accepted, each corruption rejected (CRC, truncated, APNG, animated
  WebP, no-entropy JPEG, mismatched MIME/magic, oversized dims, oversized bytes declared and
  streamed), reservations under races, and publication gating (unpublished, hidden, after
  rollback). Use a deterministic Images *test double* and say so in the test name.
- SEO: head for each page type, JSON-LD types and only-visible data, sitemap/robots/llms,
  redirects, 404, escaping of hostile titles (`</script>`, quotes, U+2028).
- renderer: every section type renders from data; edited text replaces the source text;
  hidden sections disappear; golden comparisons of the seed against the old pages.
- SSR fidelity: render each seed page with the real client (happy-dom). Every snapshot text
  chunk exists in the rendered DOM, and both have the same single h1.
- editor (mounted): save/publish/rollback flows, 409 handling, import never publishes, the
  unsaved-copy banner and pending slot, the error mapping covers every code the API can
  return (iterate the code list from the Worker source).
- live patches: the pure function and the guarded SQL give identical documents; idempotent;
  no-op when the pointers moved.

## Layer 2 — Real local Cloudflare runtime

`scripts/cms-preview.mjs` builds, then starts `wrangler dev` (local D1/R2/Images, **never
--remote**) behind a tiny loopback proxy that injects a **signed synthetic Access assertion**
(fresh RSA key per run, the issuer `https://local-preview.cloudflareaccess.com` and its JWKS
served by the proxy). The proxy accepts only loopback Host/Origin and rejects cross-site and
framed requests. Smoke scripts against it: upload all formats, save/publish/reload, restart
the Worker (persistence), rate-limit final slot, restore, snapshot byte equality. Also run one
**native** proof of each platform call (the `redirect` incident in 04).

## Layer 3 — e2e (Playwright) local or production

The suites (`scripts/e2e/run.mjs --base URL --suites api,editor,public,ssr [--production]`):
- **api**: about 21 security checks. Rejected writes leave content byte-identical.
- **editor**: real Chromium: draft privacy, publish, each language, price tool,
  hide/add/reorder sections, upload + use a photo, new page, design change, two-editor
  conflict, SEO counters, preview link behaviour, 390 px no-overflow, rollback, zero console
  errors (sandbox-iframe Playwright noise classified separately, plus one check with real
  mouse clicks).
- **public**: every sitemap URL: status, one h1, title/description/canonical/hreflang,
  JSON-LD, internal links 200; www 301 and Access redirects in production.
- **ssr**: raw HTML without JS has the h1 and ≥200 characters of text, and every raw text
  chunk exists in the rendered page.

Safety rules for running e2e against production:
- Snapshot `GET /api/admin/content` and `/api/cms/document` first. **Abort if the draft
  differs from published** (unsaved owner work) unless `--allow-dirty` is passed.
- Whatever happens (failure, Ctrl-C), finally verify the published document is
  byte-identical to the snapshot, and roll back through the API if it is not.
- Use an Access service token, allowlisted temporarily (see 04). Its secret is injected by the
  environment and never printed.
- Print the uploaded test media keys so someone can delete them afterwards.
- Respect the budgets. Report a rate-limited backup as a warning, not a failure.

## Evidence discipline

Record what each layer proves and what it does not (for example "synthetic signed identity,
not a real Access login"; "Images test double, not production decoder"). Never present
local results as a production claim.
