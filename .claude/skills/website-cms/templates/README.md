# Templates

Working code from the production CMS, made generic. Copy the tree into the project root,
then adapt. **Typechecked (`tsc --strict`) and covered by `tests/cms-core.test.mjs`
(8 contract tests, passing) as shipped in this skill.**

## Files

| File | What it is | Adapt? |
|---|---|---|
| `migrations/0001_cms_core.sql` | Revisions, pointer row, immutability/retention/budget triggers, request budgets, upload ledger | Only the byte cap (size it from your document). Never edit after it has been applied: add `0002_…` |
| `src/cms/config.ts` | Locales, brand, canonical origin, business schema type, reserved slugs | **Yes, first** |
| `src/cms/schema.ts` | Types + pure validator (Checker combinators, `isSafeCmsUrl`, `withinByteLimit`, reference pass) | **Yes**: replace the section union/collections with your inventory. Keep the machinery and the URL gate |
| `src/cms/seed.ts` | `createCmsSeed()` starter | **Yes**: today's site as a document |
| `src/cms/render-utils.ts` | Visibility rules, localized text, images, prices, theme CSS variables | Extend; keep visibility rules in one place |
| `src/cms/routing.ts` | URL ↔ page, locale prefixes, 308 canonical redirects | Rarely |
| `src/cms/seo.ts` | Head tags, hreflang, JSON-LD (visible data only), escaping, `safeJson` | Add JSON-LD types your pages show |
| `worker/index.ts` | Entry: www→apex, editor host, rate limit, CMS, SEO HTML, assets with real 404s, security headers | CSP hosts only if you add third parties |
| `worker/cms-routes.ts` | API routes, body parsing, public projection, per-isolate cache | Projection field lists when the schema changes |
| `worker/cms-auth.ts` | Access JWT verifier (RS256/JWKS, iss/aud/exp/nbf, allowlists) | **No** |
| `worker/cms-store.ts` | CAS append/publish/rollback/prune | **No** (constants only) |
| `worker/cms-request-budget.ts`, `media-budget.ts` | SQL fixed-window budgets, upload reservations | Limits only |
| `worker/media.ts` | Upload preflight → Images re-encode → R2 UUID key → publication-gated serving | Limits only |
| `worker/cms-recovery.ts` | Backup export, draft-only restore, orphan dry-run | No |
| `worker/seo.ts` | robots/sitemap/llms.txt, route HTML rewrite, text snapshot | Snapshot markup for your section types |
| `src/admin/admin-api.ts` | Typed editor client with error codes | No |
| `src/admin/unsaved-copy.ts` | localStorage safety copy of unsaved work (+ pending slot) | Key name only |
| `wrangler.toml` | Bindings, vars, assets config, separate preview resources | **Yes**: every `<placeholder>` |
| `.github/workflows/deploy.yml` | Build (lint+test) → migrate → deploy | Database name |
| `tests/d1-sqlite.mjs` | D1 on `node:sqlite` with D1's trigger-inclusive `meta.changes` | No |
| `tests/fake-access.mjs` | Real RS256 keys + JWKS through the verifier's injected fetch | No |
| `tests/cms-core.test.mjs` | Phase-gate tests (validator, CAS, auth, API, projection, SEO, 404s) | Extend per slice |

Not included as code (site-specific; follow the references): the React renderer and
approved layouts (07), the editor UI (09), live patches (11), e2e suite (12).

## Install and run

```bash
npm i -D typescript tsx wrangler @types/node
```

```bash
node --import tsx --test --test-concurrency=1 tests/*.test.mjs
```

```bash
npx tsc --noEmit
```

Suggested `package.json` scripts:

```json
{
  "scripts": {
    "test": "node --import tsx --test --test-concurrency=1 tests/*.test.mjs",
    "lint": "tsc --noEmit",
    "prebuild": "npm run lint && npm test",
    "build": "vite build"
  }
}
```

`tsconfig.json` needs `"strict": true`, `"lib": ["ES2022", "DOM", "DOM.Iterable"]`,
`"moduleResolution": "bundler"`, and `worker/`, `src/` in `include`. Node ≥ 22.5 for `node:sqlite`.

## Adapting order

1. `config.ts` → 2. `schema.ts` + `seed.ts` (seed must validate) → 3. `cms-routes.ts` projection
lists → 4. `seo.ts`/`worker/seo.ts` for your section types → 5. `wrangler.toml` → 6. run tests,
then add one test per new rule. Keep every comment that explains *why*; they record incidents.
