# 15 — Adapting the CMS to a new website

## Step 1 — Inventory the site (one afternoon, saves weeks)

For every page (and every locale), list in a table:

| Page | Block (visual) | Content fields | Images | Links/CTAs | Data from elsewhere (prices, reviews) | Proposed section type + variant |
|---|---|---|---|---|---|---|

Also list the shell: nav, footer, floating widgets, modals, forms, 404 page, and **every
short UI string** (buttons, filters, badges, aria labels shown on screen).

Sources to read: page components, data files (`src/data/*`), translation files, any old CMS
or KV payload (export it privately first), `index.html` meta, sitemap and manifest.

Classify pages:
- **landing** (home, category hubs, contact, FAQ): composed of sections.
- **editorial** (guides, about, blog posts): text-first. Use `richText` or the article format.
- **product** (anything with a price or booking/inquiry): bound to a `products[]` entry.

## Step 2 — Choose the section vocabulary

Start from the 14 types in 02-content-model and delete those you don't need. Add a new type
only when no existing type plus a variant can express the block. For each type, list
variants = the visual layouts that exist today. Name them by look (`banner`, `split`,
`grid`, `carousel`), not by page.

Domain mapping examples:

| Site type | Products are | Useful extra sections |
|---|---|---|
| Restaurant | menu items / set menus (price, allergens list) | `menu` (categories → items), opening hours in `practicalInfo` |
| Agency/consultancy | services (from-price or none) | `caseStudies` → cardGrid, `team`, `logos` gallery |
| Clinic | treatments | `faq`, `team` (practitioners), `contact` with booking link |
| Hotel/B&B | rooms (price per night) | `gallery`, `inclusions` (amenities), `practicalInfo` (check-in) |
| Shop (no cart) | products with price | `productGrid`, `cta` to WhatsApp/email inquiry |

For carts, payments or bookings, use a separate system or Worker routes with their own
storage. Never put orders or personal data into the content document.

## Step 3 — Keep the design: approved layouts first

If the owner approved the current look, keep the existing components and bind content into
them (07 strategy B). Write golden tests: the seed rendered through the CMS equals the old
page's text, images and order. Only then remove the old hard-coded data. Do the pages in
this order: shell/contacts → home → hubs → editorial → product detail → blog/new pages.

## Step 4 — Configure

- `src/cms/config.ts`: `BRAND_NAME`, `CMS_LOCALES`, `DEFAULT_LOCALE`, `LOCALE_NAMES`, `OG_LOCALES`,
  `RTL_LOCALES`, `DEFAULT_CANONICAL_ORIGIN`, `BUSINESS_SCHEMA_TYPE` (JSON-LD) and `RESERVED_SLUGS`.
  Add the review source domain(s) if the site shows reviews.
- Rename the bindings and resources in `wrangler.toml`. Set the Access vars.
- Seed: write `createCmsSeed()` from the inventory, with provenance in `source`.

## Step 5 — Coverage matrix as the definition of done

`docs/cms-coverage.md`: every visible field → document path → editor control → renderer →
test. Note: **a typed editor control is not proof that the public renderer reads the
field.** Each row needs a test showing that an edit changes the public output.

## Step 6 — Work in slices, each with a gate (see SKILL.md phases)

Commit per slice with a clear message. Keep a `docs/CMS-GO-LIVE.md` handoff that is always
current: what works, the go-live steps, the budget, the owner guide, and what is not
verified.

## If the site is not React/Vite

The backend (D1, CAS, Access, media, budgets, SEO rewrite, sitemap) is framework-agnostic.
For a static or multi-page site, let the Worker render whole pages from the document with
escaped templates (the SSR snapshot code is a starting point), and serve the editor as a
separate small SPA at `/admin`. Next.js/Astro on Workers can call the same store functions
from server code. Keep the validator shared between editor and server.

## If the site already has an admin or a KV store

1. Export the old data privately and diff it with the source code. Keep the newest
   approved values, but do not import stale fields over later source corrections.
2. Keep the old public endpoint read-only (`/api/cms` compatibility shape built from the
   new projection) until nothing reads it.
3. Remove PIN/localStorage auth completely. Never restore it from history.
4. Separate private records (bookings, messages) into their own store, or delete them with
   the owner's agreement and a retention decision.
