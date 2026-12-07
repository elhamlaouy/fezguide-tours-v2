# 13 — Deploy and go-live

Templates: `templates/wrangler.toml`, `templates/.github/workflows/deploy.yml`.

## Resources (one set per environment; never share prod with preview)

| Binding | Resource | Notes |
|---|---|---|
| `CMS_DB` | D1 `<site>-cms` (+ `<site>-cms-preview`) | `migrations_dir = "migrations"` |
| `CMS_MEDIA` | R2 `<site>-cms-media` (+ preview) | private; no public domain |
| `CMS_IMAGES` | `[images] binding` | re-encode uploads |
| `CMS_PUBLIC_RATE_LIMITER` | `[[ratelimits]]` 600/60 s | separate `namespace_id` for previews |
| `ASSETS` | `[assets] directory="./dist"` | `not_found_handling="none"`, `run_worker_first` list |

Vars: `CANONICAL_ORIGIN`, `CMS_REDIRECT_HOSTS`, `CMS_EDITOR_HOSTS`, `ACCESS_TEAM_DOMAIN`,
`ACCESS_AUD`, `ACCESS_ALLOWED_EMAILS`, `CMS_PUBLIC_RATE_LIMIT_REQUIRED="true"`, optional
`CMS_SLUG_REDIRECTS`, and `ACCESS_ALLOWED_SERVICE_TOKENS` (only during e2e runs). Mirror the
vars and bindings under `[previews.*]` with **separate** preview resources. An early mistake
was a preview KV namespace that pointed at production.

Create the resources with `wrangler d1 create`, `wrangler r2 bucket create`, or the
Cloudflare API/MCP, and only with the owner's approval (R2 needs its subscription enabled).
Keep `wrangler.cms-local.toml` with placeholder ids for local proofs. Comment it "never
deploy, never --remote".

## CI (GitHub Actions on push to main)

```
npm ci → npm run build (prebuild: tsc + full tests) →
wrangler d1 migrations apply <db> --remote →  wrangler deploy
```
Secrets: `CLOUDFLARE_API_TOKEN` (scoped to Workers, D1 and R2 edit on that account) and
`CLOUDFLARE_ACCOUNT_ID`. **Migrate before deploy.** New code fails closed if its tables are
missing. Pin Node (`.node-version`) and the Wrangler version.

## Go-live sequence (owner + agent)

1. Merge, so CI deploys to `<worker>.<account>.workers.dev`.
2. Create the Access application (see 04) for workers.dev and the domain's `/admin` and
   `/api/admin`. Put the AUD in `wrangler.toml` and commit (CI redeploys).
3. Open `/admin` on workers.dev, sign in with the email code, click **Load the current website
   content**, review, then **Publish**. Check the public site in a private window.
4. Move the domain: remove the custom domain from the old Worker/Pages project, then add the
   custom domain (apex + www) to the new Worker. Rollback plan: re-attach the domain to the
   old project. No data is lost.
5. Check `https://domain/`, `/admin` (Access login), `www` → 301, sitemap, robots and a page
   without JS.
6. Run the e2e suites against production with a temporary service token (see 12). Remove the
   token from the allowlist afterwards.
7. Search Console: submit the sitemap. Optional: enable Web Analytics (and allow its CSP hosts).
8. Hand over the owner quick guide (below) and fill in `checklists/go-live.md`.

## Free-plan budget (what actually fit)

| Service | Free allowance | Measured use |
|---|---|---|
| Workers | 100k req/day, **10 ms CPU/request** | about 2 ms warm public page after the per-isolate cache; editor load OK after trusted reads |
| D1 | 5M rows read/day, 100k writes/day, 500 MB/db | 1–2 row reads per page view; revisions ≈ 100 × doc size |
| R2 | 10 GB, 1M class A, 10M class B / month | uploads capped by the app budget |
| Images | 5,000 unique transformations/month | 1 per upload |
| Access | 50 users | 2 editors |
| Rate limiting binding | free | 600 dynamic req/min per location |

Measure the CPU yourself (`wrangler tail` / dashboard CPU time) after the first publish. CPU
error 1102 shows up as intermittent "Worker exceeded resource limits".

## Owner quick guide (adapt and hand over)

1. Go to `domain/admin` and sign in with the code sent to your email.
2. Choose a page, then click a part of the preview to edit it. Use the language tabs.
3. **Save draft** whenever you like; it is private. **Publish** makes it live immediately and
   shows you what changed first.
4. Photos: Photo library → Upload a photo (add a description), then choose it on a section.
5. Prices: open the tour/product, Price tab, or the Pricing button in the preview.
6. Mistake? History & backups → choose an earlier version → Rollback. Nothing is ever
   deleted by a rollback.
7. If something fails, the message says whether your changes are safe and what to do.
