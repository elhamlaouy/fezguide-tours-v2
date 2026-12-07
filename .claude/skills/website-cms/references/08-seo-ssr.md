# 08 — SEO and server-side HTML

Everything here is generated from the **published, projected** document on each request.
An owner's edit reaches search engines without a deploy.

## Per-route HTML rewrite (`rewriteRouteHtml`)

The Worker fetches `/index.html` from ASSETS (controlled markup, not CMS HTML) and:
1. Removes `<title>`, description/robots/OG/Twitter meta, canonical and hreflang links, and
   any existing JSON-LD or embedded-document script. It also removes stale image preloads but
   keeps font/script/style preloads.
2. Adds a hero image preload (only manifest derivative paths, with `fetchpriority="high"`).
3. Sets `<html lang="{lang}" dir="ltr|rtl">`.
4. Injects `routeSeoHead(doc, route, origin)` plus `<meta name="cms-canonical-origin">`.
5. Injects the embedded document `<script id="cms-published-document" type="application/json">`.
6. Replaces `#root`'s content with a **text snapshot** of the page.
7. Returns status 200, or 404 for unknown routes (with a localized "Page not found" h1 and
   `noindex`). Use `Cache-Control: no-store` so a publish shows immediately.

Answer only `GET`/`HEAD` requests that accept HTML, for non-file paths outside reserved
prefixes, when a published revision exists. Otherwise fall through to assets.

## `routeSeoHead` (shared by Worker and client transitions)

- `<title>`: `seo.title` or the page title, plus `| Brand` unless the brand is already in it.
- description: `seo.description` if set. Otherwise the first enabled section text of 60
  characters or more, cut at a word boundary to 157 characters plus "…".
- robots: `noindex,follow` for `seo.noIndex` or 404, otherwise `index,follow`.
- canonical: `origin + pagePath(page, lang)`. hreflang for every available locale plus
  `x-default`.
- OG/Twitter: title, description, `og:type` (`article` for blog posts and guide articles,
  otherwise `website`), `og:locale`, `og:site_name`, `og:url`, `og:image` (seo.image, or the
  first visible section image, made absolute), `twitter:card summary_large_image` if there is
  an image.
- JSON-LD array (only data that is **visible on the page**; nothing invented):
  - `WebSite`, the business type (`LocalBusiness`/`TravelAgency`/`Organization`…) with phone,
    email, address split into street/postal code, logo, `sameAs` from https social URLs, and
    `WebPage`.
  - `BreadcrumbList` for non-home pages: Home, then up to 2 public parents, then the page.
    Parents use their **menu label** when one exists. Use a bounded walk (≤8 steps) so a bad
    graph cannot loop.
  - `Product` with an `Offer` only when that product's price is shown by an enabled booking
    section on the page.
  - `FAQPage` with exactly the questions rendered by enabled FAQ sections, in the same
    language.
  - `BlogPosting` for a post page (headline, datePublished if ISO, author = the person before
    " — ", publisher, image, articleSection), or `Article` for a guide article (editorial,
    has a parent, no children) with the organization as author and no fake dates.
- `applyRouteSeo(document, doc, route)` runs the same function on SPA navigation and replaces
  the same set of head nodes, so client navigation and a fresh load produce identical heads.

Escaping: `escapeHtml` for every text and attribute value.
`safeJson(v) = JSON.stringify(v)` with `<` → `<`, `>` → `>`, `&` → `&`,
U+2028/2029 escaped. Use it for every JSON placed in HTML.

## Text snapshot inside `#root` (`ssr-snapshot.ts`)

React's `createRoot().render()` replaces the snapshot on mount, so it must contain **only
text that the visitor also sees after hydration** (no cloaking): nav links, breadcrumb, a
single h1, section headings, paragraphs, lists, cards with links and prices, FAQ,
itinerary, inclusions, facts, article body and footer. Rules: every string is escaped,
every URL passes `isSafeCmsUrl`, and no CMS value becomes a tag name, attribute name or
class. Cache it per `(revision, pageId, language)` in the isolate. A fidelity test renders
every seed page with the real client and asserts each snapshot text chunk appears in the
rendered DOM and that both have the same single h1.

## Discovery endpoints

- `/robots.txt`: `Allow: /`, `Disallow: /admin`, `Disallow: /api/`, `Sitemap: <origin>/sitemap.xml`.
  The editor host gets `Disallow: /`.
- `/sitemap.xml`: every public, non-noindex page × each available locale, with
  `xhtml:link rel=alternate hreflang` siblings and `<lastmod>` = published revision
  `created_at`.
- `/llms.txt` (llmstxt.org): `# Site`, `> summary`, language note, Contact, Main pages, the
  products with prices, Guides, Blog, FAQ answers shown on the site, and an Optional sitemap
  link. It contains only public, indexable content and reuses the same
  "guide article"/"blog post" rules as JSON-LD so the two agree.

Delete any static `public/sitemap.xml` and `robots.txt` once the Worker generates them, or
make sure the Worker answers first.

## Routing rules (`src/cms/routing.ts`)

- Default locale has no prefix (`/about`), others are prefixed (`/fr/about`). Home is the
  locale root.
- `pagePath(doc, id, lang)` uses the page's preferred slug (`seo.canonical` if it is a
  relative route, otherwise `slug`).
- `resolveRoute(url, doc)` finds the page by preferred slug, then slug, then id. Old query
  links (`?page=`, `?tour=`, `?lang=`) and non-preferred aliases produce a **308** to the
  canonical path, keeping other query params and the hash.
- `CMS_SLUG_REDIRECTS` (trusted deployment JSON, ≤100 entries, validated) maps retired slugs
  to current page ids.
- A missing locale version of a page is unavailable (404, `noindex`) and is excluded from
  hreflang, sitemap and nav. It is never silently shown in another language unless that
  page's `localeFallback` says so.

## Verify without JavaScript

For each sitemap URL: status 200, exactly one `<h1>`, title, description 120–160 characters
(warn), canonical equal to the URL, hreflang set, parseable JSON-LD, all internal links
returning 200, and snapshot text ≥200 characters. `scripts/e2e` does this (see 12).
