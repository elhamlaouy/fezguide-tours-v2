# 05 — Worker entry and CMS API

Templates: `templates/worker/index.ts`, `templates/worker/cms-routes.ts`.

## Route table (exact methods; everything else is 404/405)

| Path | Method | Auth | Body | Success |
|---|---|---|---|---|
| `/api/cms/document` | GET | public | — | `{version, document}` (projected published doc or `null`) |
| `/api/admin/content` | GET | editor | — | `{version, draftRevision, publishedRevision, document}` |
| `/api/admin/content/draft` | PUT | editor | `{expectedVersion, document}` exactly | `{version, draftRevision, published:false}` |
| `/api/admin/content/publish` | POST | editor | `{expectedVersion}` exactly (≤4 KB) | `{..., published:true}` |
| `/api/admin/content/rollback` | POST | editor | `{expectedVersion, revision}` exactly | `{..., published:true}` |
| `/api/admin/content/validate` | POST | editor | `{document}` | `{valid:true}` / 422 |
| `/api/admin/content/revisions` | GET | editor | `?limit≤100&before=N` only | `{revisions:[{version,kind,actor,created_at,source_revision}]}` |
| `/api/admin/content/revisions/N` | GET | editor | — | one revision with document |
| `/api/admin/media` | POST | editor | raw image | 201 `{media, previewSrc}` |
| `/api/admin/media/<key>` | GET, HEAD | editor | — | image bytes |
| `/media/<key>` | GET, HEAD | public, publication-gated | — | image bytes |
| `/api/admin/recovery/backup` | GET | editor (recovery budget) | — | backup JSON |
| `/api/admin/recovery/restore` | POST | editor | `{backup, revision, expectedVersion}` | new draft |
| `/api/admin/recovery/orphans` | GET | editor | — | dry-run list, `deleted: 0` |

Order inside the handler: path class → **verify identity** (admin) → origin check → media
key pattern → method table (405 with `Allow`) → `CMS_DB` present (else 503) → **request
budget** → body parse → work. Wrap the work in try/catch. A `CmsError` becomes
`{error: code}` with its status (plus `Retry-After`). Anything else becomes 503
`cms_unavailable`.

## Body parsing (`requestJson(request, maxBytes)`)

- `Content-Type` must be exactly `application/json` (optional `charset=utf-8`), otherwise 415.
- Any `Content-Encoding` returns 415 (no zip bombs).
- Reject a `Content-Length` above the limit before reading (413). Stream-count the bytes
  anyway and cancel the reader when the limit is passed (413). Clients can lie about length.
- Decode with `TextDecoder('utf-8', {fatal:true})`. Invalid JSON or a non-object returns 400.
- `exactFields(body, [...])`: no extra or missing keys, otherwise 400 `invalid_request`.
- `requireVersion(n)`: a safe non-negative integer, otherwise 400.

## Status codes the editor must understand

400 invalid_* · 401 unauthorized · 403 forbidden_origin · 404 not_found/revision_not_found ·
405 method_not_allowed · 409 version_conflict/draft_missing · 413 request_too_large/document_too_large/media_too_large/backup_too_large ·
415 unsupported_media_type/encoding · 422 invalid_document/invalid_image/invalid_media_metadata/invalid_backup ·
429 cms_request_rate/cms_public_rate/media_upload_rate/media_storage_budget · 503 cms_unavailable/media_unavailable ·
507 cms_revision_storage_budget.

## Public projection (`publicCmsDocument`)

The published document can still contain hidden things (`enabled:false`, `published:false`).
The projection:
1. Keeps only allowlisted top-level fields (an unknown future field is not public by default).
2. Computes hidden page ids and product ids **to a fixed point**: a page under a hidden
   parent, a page bound to a hidden product, a product whose page is hidden, and every
   copy of a hidden entity elsewhere. A hidden item must be hidden *everywhere it appears*.
3. Walks the tree, drops hidden records, and filters id arrays (`productIds`, `reviewIds`)
   that point at hidden items.
4. Drops media rows that are referenced *only* by removed content. This also covers
   `mediaId` references, `src` strings and `](media:<id>)` inside article text.

## Per-isolate public cache (CPU fix)

```ts
const publicCache = new WeakMap<D1, {version, document, createdAt}>();
async function readPublicDocument(db) {
  const { published_revision: version } = await db.prepare('SELECT published_revision FROM cms_documents WHERE id = 1').first();
  if (!version) return null;
  const cached = publicCache.get(db);
  if (cached?.version === version) return cached;           // 1 tiny query per request when warm
  const row = await db.prepare('SELECT document, created_at FROM cms_revisions WHERE version = ?').bind(version).first();
  const entry = { version, document: publicCmsDocument(JSON.parse(row.document)), createdAt: row.created_at };
  publicCache.set(db, entry); return entry;
}
```

This is safe because revision N never changes. A publish or rollback changes the pointer, so
the next request reloads. Measured: about 16 ms CPU before, about 2 ms warm and about 6 ms cold.

## Security headers (on every response)

```
Content-Security-Policy: default-src 'self'; script-src 'self' https://static.cloudflareinsights.com;
  style-src 'self' 'unsafe-inline'; img-src 'self' https: blob:; font-src 'self';
  connect-src 'self' https://cloudflareinsights.com; frame-src 'self' about:; frame-ancestors 'none';
  base-uri 'self'; form-action 'none'; object-src 'none'
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
Strict-Transport-Security: max-age=31536000
```

Add Cloudflare Web Analytics hosts only if it is enabled. Its auto-injected beacon was blocked
on every page until the two hosts were allowed. Never add `'unsafe-inline'` to `script-src`.
The embedded document is `type="application/json"` and is not executed. Admin/API JSON is
`Cache-Control: no-store`. Mirror the CSP in `public/_headers` for asset-only responses.

## Hostname handling

- `CMS_REDIRECT_HOSTS="www.example.com"` gives a 301 to `CANONICAL_ORIGIN` with path and query
  kept.
- `CMS_EDITOR_HOSTS="app.example.com"`: robots disallow all. Page routes 302 to `/admin`
  with `X-Robots-Tag: noindex`. Admin, API, media and static files pass through. This avoids a
  duplicate public site on the editor host.
- `canonicalOrigin(configured)` accepts only `https://host` with no path, query or credentials.

## Rate limiting public dynamic routes

Use the Workers Rate Limiting binding (`[[ratelimits]] simple = {limit=600, period=60}`) with
the constant key `cms-dynamic`. Use no IP keys, which avoids storing personal data. When
`CMS_PUBLIC_RATE_LIMIT_REQUIRED="true"` and the binding is missing, return 503 instead of
running unprotected. Static assets are not counted.

## Static assets and real 404s

`[assets] not_found_handling = "none"` plus `run_worker_first = ["/*", "!/assets/*",
"!/images/*", "!/fonts/*", "!/favicon.svg"]`. In the Worker:
- A missing **page-style** route (no extension, not reserved) returns the app shell
  (`/index.html`). This is needed for `/admin` and for the period before the first publish.
- A missing **file-like** path (`/.env`, `/wp-login.php`, `/old.jpg`) or a reserved folder
  (`/assets`, `/images`, `/fonts`, `/media`, `/.well-known`) that would answer with HTML
  returns `404 Not found`, `noindex`. Otherwise crawlers see soft-404s, and a missing script
  chunk returns HTML.
- Admin paths are always routed through the CMS handler first, even without D1, so writes
  can never fall through to assets.
