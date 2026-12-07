# 01 — Architecture

## Why this shape

The site was a Vite + React SPA on Cloudflare Workers Static Assets. The previous "admin" kept
a PIN and wrote one KV key. It had no drafts, no history and no real authentication, and two
editors could overwrite each other. The rebuild kept the frontend stack and hosting, and
added:

| Need | Choice | Why not the alternative |
|---|---|---|
| Authoritative content store with atomic writes | **D1** (SQLite) | KV is eventually consistent and has no transactions, so it cannot do compare-and-swap. KV is acceptable only as a derived cache |
| History, drafts, rollback | Append-only `cms_revisions` + one pointer row | Editing rows in place loses history and makes rollback unsafe |
| Editor login | **Cloudflare Access** (email one-time code) + JWT verification in the Worker | Storing passwords/PINs makes the site responsible for credentials; Access free tier covers 50 users |
| Photos | **R2** private bucket + **Images** binding re-encode | A public bucket leaks unpublished photos; a presigned URL cannot validate content |
| SEO for a SPA | Worker rewrites `index.html` per route from the published document | Without it, crawlers see one generic title for every URL |
| Editor UI | Lazy-loaded React route inside the same app | It reuses the real renderer for an exact live preview; the editor code is not in the public bundle |

## Request flow

```
fetch(request)
 1. www/alias host?                → 301 to CANONICAL_ORIGIN (keeps path+query)
 2. editor-only host (app.)?       → robots "Disallow: /", page routes 302 → /admin
 3. dynamic path + rate limiter    → 429 {"error":"cms_public_rate"} / 503 if limiter missing but required
 4. /admin*, /api/admin*, /media/upload-*, /api/cms* → CMS handler
      admin: verify Access JWT → 401 | origin check → 403 | method table → 405
             request budget (D1) → 429 | handler → JSON (Cache-Control: no-store)
      /admin HTML (authenticated GET) → falls through to assets (app shell)
 5. /api/* anything else           → 404 JSON
 6. page route (GET/HEAD, Accept html, not a file) and a published revision exists
      → SEO response: rewritten index.html (head, snapshot, embedded doc), 200 or 404
      → /sitemap.xml /robots.txt /llms.txt generated
 7. ASSETS.fetch; missing page-style route → app shell; missing file-like/reserved path → real 404
 8. security headers on everything
```

## Data flow

```
Editor (browser)
  GET  /api/admin/content            → {version, draftRevision, publishedRevision, document}
  PUT  /api/admin/content/draft      {expectedVersion, document}  → new 'draft' revision
  POST /api/admin/content/publish    {expectedVersion}            → new 'publish' revision (copy of draft)
  POST /api/admin/content/rollback   {expectedVersion, revision}  → new 'rollback' revision (copy of old)
  POST /api/admin/content/validate   {document}                   → {valid:true} | 422
  GET  /api/admin/content/revisions[?limit&before]                → list (no documents)
  GET  /api/admin/content/revisions/N                             → one document (read-only)
  POST /api/admin/media  (raw image body, X-CMS-Metadata header)  → {media, previewSrc}
  GET  /api/admin/media/<key>                                     → private preview
  GET  /api/admin/recovery/backup | /orphans ; POST /restore

Public
  GET /api/cms/document → {version, document: projected published doc}
  GET /media/upload-<uuid>.<ext> → only if visibly referenced by the published doc
  HTML pages embed the projected doc as <script id="cms-published-document" type="application/json">
```

## Version arithmetic (important)

`cms_documents.version` counts every append. Each write is `version = expectedVersion + 1`
and inserts revision number `version`. After a save, `draft_revision = version`. After a
publish or rollback, both `draft_revision` and `published_revision` equal `version`. The
editor's status line is therefore simple:
- `dirty` → "Unsaved changes"
- `publishedRevision === draftRevision` → "Published — up to date"
- otherwise → "Draft saved, not published yet"

## Repository layout (target)

```
migrations/0001_cms_core.sql        consolidated schema (templates/migrations)
worker/index.ts                     entry: redirects, editor host, rate limit, CMS, SEO, assets, headers
worker/cms-routes.ts                route table + public projection + cached public read
worker/cms-store.ts                 CmsStore (CAS append, publish, rollback, prune)
worker/cms-auth.ts                  Access JWT verifier
worker/cms-request-budget.ts        D1 fixed-window rate limits per identity + site
worker/media.ts, media-budget.ts    uploads, preflight, re-encode, reservations, serving
worker/cms-recovery.ts              backup/restore/orphan dry-run
worker/seo.ts, ssr-snapshot.ts      HTML rewrite, sitemap/robots/llms, text snapshot
src/cms/config.ts                   locales, brand, canonical origin default
src/cms/schema.ts                   types + validator (shared by Worker and browser)
src/cms/seed.ts                     createCmsSeed(): today's site as a document
src/cms/render-utils.ts             localizedText, isPublicPage, resolveImage, themeStyle, ...
src/cms/routing.ts                  pagePath, resolveRoute (URL is the source of truth)
src/cms/seo.ts                      routeSeoHead (shared server + client transitions)
src/cms/public-document.ts          read embedded snapshot, fetch fallback, lazy admin loader
src/cms/PageRenderer.tsx, SectionRenderer.tsx   generic section rendering
src/cms/ui-copy.ts                  registry of editable interface strings with defaults
src/admin/*                         editor app (lazy)
tests/*.test.mjs                    node:test suites (SQLite-backed D1, signed fake Access)
scripts/e2e/*                       Playwright e2e against local or production
scripts/cms-preview.mjs             local workerd preview with signed synthetic identity
```

The schema, routing, SEO and render utilities are **shared** between Worker and browser.
Keep them free of DOM and Cloudflare globals. Use structural interfaces for D1/R2/Images so
the browser bundle and Node tests need no Cloudflare types.
