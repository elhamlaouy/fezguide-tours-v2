---
name: website-cms
description: Build a production-grade, owner-friendly CMS for any existing or new website on Cloudflare (Worker + D1 + R2 + Access), proven on a live multilingual site. One typed JSON content document, append-only revisions with compare-and-swap, private drafts, one-click publish and rollback, safe photo uploads, a live-preview visual editor, and server-rendered SEO (meta, JSON-LD, sitemap, robots, llms.txt). Use this skill whenever the user wants to make a website editable, add an admin/editor/back office, "add a CMS", let a client change texts/photos/prices/pages without a developer, move a hard-coded React/Vite/static site onto editable content, migrate off a PIN/localStorage/KV "admin", or asks about drafts, publishing, rollback, content versioning, media uploads or SEO for CMS pages, even if they never say "CMS".
---

# Website CMS (Cloudflare edition)

This skill packages a CMS architecture that runs in production for a trilingual tourism site
(about 80 public pages, about 650 KB of content, on Cloudflare's free plan). It covers
architecture, code templates, the order of work, and the incidents that happened along the
way, so the next site gets the same result in days instead of weeks.

Any agent can use it: the files are plain Markdown and TypeScript/SQL with no tool-specific
syntax. Read this file first, then open the reference files only when you reach the step that
needs them.

## What you are building

```
Browser ──► Cloudflare Worker (one entry, worker/index.ts)
             ├─ /admin, /api/admin/*  → Cloudflare Access JWT verified IN the Worker → editor API
             ├─ /api/cms/document     → published, visibility-projected document (public)
             ├─ /media/upload-*       → R2 object, served only if the PUBLISHED doc shows it
             ├─ /sitemap.xml /robots.txt /llms.txt → generated from the published doc
             ├─ page routes           → index.html rewritten with per-page SEO head,
             │                          text snapshot in #root, published doc embedded as JSON
             └─ static assets         → ASSETS binding (real 404s for missing files)
D1  : cms_documents (one pointer row) + cms_revisions (append-only JSON documents)
      + budget/rate tables enforced by triggers and conditional SQL
R2  : private bucket of re-encoded uploads (UUID keys)
Images binding: decode + re-encode every upload (strips EXIF, rejects disguised files)
React app: renders pages from the document; the editor is a lazy-loaded route on the same app
```

Main ideas. Each one is explained in the reference files:

1. **One document, many revisions.** All site content (settings, theme, nav, footer, interface
   text, pages with ordered sections, products, posts, FAQ, team, media library, reviews) is
   ONE versioned JSON document. A save appends a revision. Publish and rollback also append
   revisions and move a pointer. Nothing is edited in place.
2. **Compare-and-swap on a version number.** Every write sends `expectedVersion`. The SQL
   checks it inside one atomic D1 batch, and a stale writer gets 409 with nothing changed.
3. **Typed schema plus a strict validator** with no defaults, merges or rewrites. Unknown
   fields, unsafe URLs, broken references and oversized values are rejected. Content is
   data, never HTML/CSS/JS.
4. **Private by default.** Drafts, uploads, history and backups need a verified identity.
   The public sees only a *projection* of the published revision, with hidden items removed
   everywhere they appear.
5. **Server does SEO.** The Worker writes title/description/canonical/hreflang/OG/JSON-LD
   and a text snapshot into the HTML for every route, generated from the published document.
6. **The owner edits in plain language.** The editor has live preview, click-a-section-to-edit,
   language tabs, a "what changed" summary before Publish, readable History, a local safety
   copy of unsaved work, and every error explained in words.
7. **Budgets everywhere.** Request rates, revision storage, upload bytes/objects and CPU per
   request are bounded, so the free plan cannot be exhausted or billed by surprise.

## Decide first (ask the user, then record the answers)

Do not invent these answers. Ask the user, and write the answers into the project docs:

| Decision | Default we recommend |
|---|---|
| Editor identities (emails) | Owner + 1 backup editor, allowlisted in Access **and** in the Worker |
| Editor hostname | Same domain under `/admin`, optionally an `app.` editor-only host |
| Locales | List them. EN unprefixed, others `/fr/...`. Ask about fallback rules per locale |
| Hosting/billing | Workers Free + D1 + R2 + Images. R2 needs a (free-tier) subscription: confirm the owner accepts it before provisioning |
| What "fully editable" means | All business text, photos, prices, SEO, nav/footer, theme tokens, section order/visibility/variants, new pages from approved section types. **Not** arbitrary HTML/JS/CSS |
| Design fidelity | Usually "the current approved design must not change". The renderer then binds content into the existing components (see references/07) |
| Bookings/forms | Out of scope for the CMS. Never store private submissions in the content document |

## The workflow (follow in order; each phase has a gate)

Write a failing test before each slice, then implement, then run typecheck + tests + build.
Commit one coherent slice at a time. Read the matching reference before each phase.

**Phase 0 — Inventory** (references/15-adapting-to-a-new-site.md)
Capture every rendered string, image, price, link and layout on every page into a *coverage
matrix*: field → document path → editor control → renderer → test.
*Gate:* nothing visible on the site is missing from the matrix.

**Phase 1 — Content model + seed** (references/02-content-model.md)
Write `src/cms/schema.ts` (types + validator) and `src/cms/seed.ts` (`createCmsSeed()`, which
builds today's site as a document). Use stable IDs, localized fields, discriminated section
union, approved variants only.
*Gate:* the seed validates; every current page is expressible; tests reject invalid/oversized/unsafe docs.

**Phase 2 — Storage** (references/03-storage-d1.md, templates/migrations)
Apply the consolidated migration and the `CmsStore` template (append, publish, rollback, prune).
*Gate:* drafts invisible publicly; a stale writer gets 409 with zero rows changed; budget triggers fire.

**Phase 3 — Auth** (references/04-auth-cloudflare-access.md, templates/worker/cms-auth.ts)
Verify the Access JWT in the Worker (RS256, issuer, audience, exp/nbf, allowlist). Fail closed.
*Gate:* anonymous, forged, expired, wrong-audience and unlisted requests get 401; encoded paths cannot bypass.

**Phase 4 — API + Worker entry** (references/05-worker-and-api.md)
Use the route table, byte-bounded JSON parsing, exact-field bodies, origin checks, request
budgets, generic errors, the public projection, and the per-isolate cache keyed by published revision.
*Gate:* every route returns its documented statuses; the public response never contains drafts or hidden items.

**Phase 5 — Public rendering** (references/07-public-rendering.md)
Render from the document. Keep approved layouts by binding sections into existing
components. Use theme tokens as CSS variables, an editable `uiCopy` registry, a lazy legacy
fallback, and read the embedded snapshot before first paint.
*Gate:* with the seed, every page matches the old site; every matrix field edit changes output.

**Phase 6 — SEO + SSR** (references/08-seo-ssr.md)
Rewrite the head per route, add a text snapshot in `#root`, sitemap/robots/llms.txt,
JSON-LD that mirrors visible content only, real 404s, canonical redirects, www→apex.
*Gate:* curl each sitemap URL without JS: one h1, correct title/description/canonical/hreflang, valid JSON-LD.

**Phase 7 — Editor** (references/09-editor-ux.md)
Build the lazy `/admin` app: page picker, live preview iframe, section panels, language tabs,
Save draft / Publish (with a change summary) / History + rollback, an empty-DB bootstrap
button, an unsaved-copy safety net, and plain-language errors. It must perform well on phones.
*Gate:* a real browser run of edit → save → reload → publish → public check → rollback (references/12).

**Phase 8 — Media** (references/06-media-r2.md)
Raw-body upload, structural preflight, Images re-encode, R2 under a UUID key, durable D1
reservations, private preview, and public only when the published document shows the photo.
*Gate:* disguised, oversized and animated files are rejected; unpublished uploads return 404 publicly.

**Phase 9 — Recovery + ops** (references/11-recovery-and-live-ops.md)
Add backup export (revisions + media hash manifest), a draft-only restore, an orphan dry-run,
the retention policy, and the pattern for patching the live document with guarded SQL.

**Phase 10 — Tests, deploy, go-live** (references/12-testing.md, references/13-deploy-and-go-live.md)
CI applies migrations then deploys; set up the Access app and AUD; load + publish content; move the domain; run e2e against production.
*Gate:* a real owner login publishes and rolls back on the live domain.

## Non-negotiables (and why)

- **Server-side identity verification.** Access in front of a path is not enough: hostnames
  you forgot (workers.dev, previews, `app.`) bypass it. The Worker checks the JWT itself and
  denies when configuration is missing. Never add a PIN, cookie trust, dev flag or "temporary" bypass.
- **Revisions are immutable**, enforced by SQL triggers and not only by code. Rollback creates
  a new revision that copies an old one. Retention may delete only old history, never the
  current draft or published revision, a referenced revision, or one of the newest N.
- **The validator never "fixes" content.** If it rewrote or defaulted values, an editor's
  valid change could be silently reverted. It rejects with a path-addressed message.
- **No CMS value ever becomes markup, a class name or a URL without checks.** Text is rendered
  as text nodes or escaped. URLs pass one allowlist function (`isSafeCmsUrl`). JSON embedded in
  HTML is escaped (`<`, `>`, `&`, U+2028/2029). Theme values map onto fixed CSS variables.
- **Publication is the only thing that makes content public.** This includes uploaded photos:
  a media row in the library is not enough. A visible published reference is required, and
  it is rechecked on every request.
- **Never echo internals in errors.** Return `{error: "code"}` with no document values,
  identities, provider messages or stack traces. The editor maps codes to sentences.
- **Fit the CPU limit.** On Workers Free (about 10 ms CPU), do not re-validate a 650 KB document
  per request. Validate on write. Reads only check the shape, and the public projection is
  cached per isolate keyed by the immutable published revision number.
- **Never bypass the store to "fix" production content.** Use a pure function plus guarded
  SQL that is a no-op unless the pointers are exactly where you expect, and keep a rollback
  script ready (references/11).
- **Report honestly.** Say which checks ran (local workerd vs production, synthetic vs real
  login). Do not claim "fully editable", "secure" or "fast" without the evidence.

## Files in this skill

| Path | Read it when |
|---|---|
| `references/01-architecture.md` | Planning; explaining the system to the user |
| `references/02-content-model.md` | Designing schema/seed/validator, localization, references |
| `references/03-storage-d1.md` | Migrations, CAS writes, triggers, retention, budgets |
| `references/04-auth-cloudflare-access.md` | Protecting the editor; Access setup; service tokens for e2e |
| `references/05-worker-and-api.md` | Worker entry, routes, request parsing, public projection, caching, headers |
| `references/06-media-r2.md` | Photo uploads, validation, publication-gated serving |
| `references/07-public-rendering.md` | React renderer, preserving an approved design, theme, uiCopy, fallback |
| `references/08-seo-ssr.md` | Head rewrite, JSON-LD, sitemap/robots/llms.txt, snapshot, 404s, redirects |
| `references/09-editor-ux.md` | Building the admin app: workflows, safety, preview, performance |
| `references/10-i18n.md` | Multiple languages: storage, fallback, routes, hreflang |
| `references/11-recovery-and-live-ops.md` | Backup/restore, orphan dry-run, patching the live document |
| `references/12-testing.md` | D1-on-SQLite harness, signed fake Access, e2e suite design |
| `references/13-deploy-and-go-live.md` | wrangler.toml, CI, Access app, domain move, free-plan budget |
| `references/14-pitfalls-and-lessons.md` | **Read before shipping.** Every production incident and its fix |
| `references/15-adapting-to-a-new-site.md` | Starting on a new website; mapping its pages to sections |
| `templates/` | Code to copy and adapt (see `templates/README.md`) |
| `checklists/` | Security and go-live checklists to fill in at the end |

## Using the templates

`templates/` holds working code taken from the production implementation and made generic
(locales and site names come from `src/cms/config.ts`). Copy it into the project, then:
rename the database, bucket and Worker; set the locales; replace the starter schema's section
list with what the site needs; and keep the security-relevant parts (auth, CAS, parsing,
budgets, media checks) unchanged unless you understand the reason they exist. The reason is
written next to each one.

The starter schema has 8 of the 14 section types described in references/02, so add the
ones the site needs. `templates/tests/` ships a D1-on-SQLite adapter, a signed fake Access
and contract tests for the phase gates. Run them as soon as the templates are copied
(`node --import tsx --test tests/*.test.mjs`), keep them green while adapting, and add one
test for each new rule. The React renderer and the editor UI are site-specific, so build
them from references/07 and references/09.

## Done means

- Owner can, on the live domain and on a phone: sign in by email code, change text in each
  language, swap a photo (upload + choose), change a price, add/hide/reorder sections, add a
  page, preview, save a private draft, publish, see the change publicly, and roll back.
- Public pages have correct server-rendered SEO; sitemap lists exactly the public, indexable
  pages; missing files return real 404s.
- Anonymous/forged requests cannot read drafts, history, backups or unpublished photos.
- Tests (unit + real local workerd + e2e) pass, and the go-live checklist is filled in with evidence.
