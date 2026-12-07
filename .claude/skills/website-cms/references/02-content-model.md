# 02 — Content model, seed and validator

## The document

One JSON object, `schemaVersion: 1`. The shape that worked:

```ts
interface CmsDocument {
  schemaVersion: 1;
  siteSettings: { siteName; phoneNumber; whatsappNumber; email; address: Localized; ...social URLs };
  theme: CmsTheme;                       // tokens only (colors hex, font enum, scale, width, spacing/radius/variant enums)
  navigation: CmsLink[];                 // {id, label: Localized, enabled, pageId XOR href}
  footer: { text: Localized; links: CmsLink[] };
  uiCopy: Record<string, Localized>;     // interface strings (buttons, labels, filters) by stable key
  pages: CmsPage[];                      // the page tree
  products: CmsProduct[];                // bookable things (tours, services, items) with price
  blogPosts, teamMembers, faqs: ...;     // collections referenced by id from sections
  media: CmsMedia[];                     // library: {id, src, alt: Localized, caption?, width?, height?, focalPoint?, source?}
  reviews: CmsReview[];                  // real third-party reviews: display/hide/reorder only
  legacy?: ...;                          // optional compatibility archive (see "Legacy archive")
}

interface CmsPage {
  id; slug; kind: 'editorial' | 'product' | 'landing'; enabled: boolean; title: Localized;
  parentId?; productId?;                 // tree + product binding
  localeFallback?: Partial<Record<Locale, Locale>>;
  seo: { title: Localized; description: Localized; canonical?; image?: CmsImage; noIndex? };
  sections: CmsSection[];
  source?: string;                       // provenance (which old file/doc it came from)
}

type CmsSection = { id; enabled; title?; eyebrow?; description? } & (
  | { type: 'hero'; variant: 'banner'|'split'|'minimal'; image?; links }
  | { type: 'richText'; variant: 'story'|'panel'; blocks: RichTextBlock[] }
  | { type: 'cardGrid'; variant; cards: {id,title,description,image?,pageId?,badge?}[] }
  | { type: 'productGrid'; variant; productIds: string[] }
  | { type: 'gallery'; variant: 'grid'|'carousel'|'story'; images: CmsImage[] }
  | { type: 'benefits' | 'practicalInfo'; variant; items: {title,description}[] }
  | { type: 'cta'; variant: 'split'|'banner'|'booking'; productId?; image?; links }
  | { type: 'reviews'; reviewIds } | { type: 'faq'; faqIds } | { type: 'team'; teamIds }
  | { type: 'itinerary'; stops } | { type: 'inclusions'; included: Localized<string[]>; excluded }
  | { type: 'contact'; variant; links }
);
interface CmsImage { mediaId: string; alt: Localized; caption?: Localized }   // per-use alt override
```

Fourteen section types covered a tourism site. For a new site, **pick only the types its
pages need**, plus a few general ones (hero, richText, cardGrid, gallery, cta, faq, contact).
Each type should have 2–3 *approved variants*, which are layouts a designer signed off. The
editor offers only those variants. A new layout needs new code, not new data.

### Design rules and their reasons

| Rule | Reason |
|---|---|
| Stable `id` per page, section, card, link and item (`/^[a-z0-9][a-z0-9-]*$/`, ≤80) | Renames and reorders must not break references, preview selection, diffs or rollback |
| `slug` separate from `id`; `seo.canonical: "/new-slug"` sets the preferred route; old slug and id stay aliases that 308-redirect | URL changes never break old links |
| References by id (`productIds`, `faqIds`, `mediaId`, `pageId`), never copied titles | One edit updates every place; the validator can check integrity |
| `Localized = Record<Locale, string>` with **all** locales always present (empty string = missing) | The validator can require exact keys; the editor can show every tab |
| Links: exactly one of `pageId` or `href` | Internal links follow slug changes; external ones are validated |
| Price lives once on the product: `{amount, currency, basis}` | One source of truth for cards, booking widget, JSON-LD and llms.txt |
| Rich text is typed blocks (paragraph, heading, quote, list, link), or a tiny safe markup parsed into a typed tree (see "Article format") | No HTML is ever stored or rendered from content |
| `enabled` on pages/sections/links, `published` on products/posts | Hide without deleting; the projection removes hidden items everywhere |
| Theme = tokens (hex colors, enums, bounded numbers) | No CSS injection; no dynamic Tailwind classes |
| Reviews: text fixed, only `enabled`/order editable, attribution URL must be the source domain | The owner cannot fabricate testimonials |

## Validator (`validateCmsDocument`)

Build it as a small combinator class (see `templates/src/cms/schema.ts`): `text(max, pattern)`,
`id`, `bool`, `num(min,max,int)`, `oneOf(...)`, `opt()`, `record(spec)` (rejects unknown keys),
`array(check, max)`, `localized(check)`, `dict(check, max)`, `url(image?)`, `date`.

Run it in two passes:
1. **Shape pass.** A JSON safety check runs first: plain objects only, depth ≤ 30, no
   `__proto__`/`constructor`/`prototype` keys, finite numbers, bounded arrays. Then the size
   check (UTF-8 bytes ≤ limit). Then the typed record walk. Errors look like
   `pages[3].sections[0].title.fr: invalid or oversized string`, capped at 100.
2. **Reference pass** (only when the shape is valid): unique ids per collection, unique
   slugs, every reference resolves, at least one page, no cyclic `parentId`, no cyclic locale
   fallback, reserved slugs (`admin api assets media images fonts en fr es`) refused,
   canonical routes unique, product pages bound to their product, booking CTA only on its own
   product page, media width/height given together, review URLs on the allowed domain.

Properties to keep:
- **Pure.** It never throws (it returns `{valid:false, errors}`), never mutates and never adds
  defaults.
- **Fast path for parsed JSON.** `validateCmsDocument(v, {parsedJson:true, sizeCheckedByCaller:true})`
  uses a cheaper safety walk, because `JSON.parse` output cannot have getters, symbols or
  holes. On Workers Free this saved several ms per request.
- **`withinByteLimit(text, limit)`**: if `text.length * 3 <= limit` it is safe without encoding.
  Encode only near the limit.
- Limits that worked: document 2,000,000 bytes; pages 150; sections/page 100; products 100;
  media 1000; generic arrays 100; text 20,000; titles 500; uiCopy keys 2000.
- Business-rule checks that the editor resolves on purpose (example: two stored prices
  disagree) go in a **separate** function (`checkPriceAgreement`). They are not validator
  errors that would block a mid-edit save or get "fixed" silently.

## `isSafeCmsUrl(value, image=false)` — the single URL gate

Accept:
- root-relative `/path`, but not `//`, `..` segments, backslashes, control or space characters,
  double-encoding (`%xx` left after one decode), or more than 2048 characters
- for images, only `/images/...(jpe?g|png|webp|avif|gif)` or `/media/...`, and never `.svg`
- `#fragment` (non-image)
- `https:` without credentials
- `mailto:` simple addresses, `tel:` digits (non-image)

Reject everything else (`http:`, `javascript:`, `data:`, protocol-relative).
Use this gate in the validator, the renderer, the SSR snapshot and the article parser.

## Seed (`createCmsSeed()`)

A pure function that returns today's site as a valid document. The seed is used to:
- bootstrap an empty database (the editor's **"Load the current website content"** button
  saves it as a private draft; nothing becomes public until Publish)
- run every test against realistic content
- render the no-database fallback (optional)

Tips:
- Build media through a helper `photo(src, alt, w, h)` that deduplicates by path and assigns
  `media-N` ids.
- Keep the original files' provenance in `source`.
- Never put secrets, bookings or private data in the seed. It is public once published.
- A test asserts the seed validates and that rendered output matches the old pages (golden tests).

## Legacy archive (only when migrating an existing data store)

If an older system's data still drives some fallback rendering, carry it in `legacy` with
an explicit allowlist of fields (`tours`, `customPages`, ...). Remove it from the editor's
save form when nothing reads it any more (`slimCmsDocument`). Older revisions with the full
archive must still validate, so make the extra fields *optional* rather than removing them
from the schema. Note: every byte in the document is multiplied by the number of retained
revisions.

## Entity ↔ page projection

Products and posts are entities that also have pages. When the editor changes an entity
(title, price, published switch), propagate the change **at authoring time** to the matching
page and sections, and only for the locales/fields that changed (`syncEntityEdits(before,
after)`), so unrelated owner copy is never reset. Example bug found by e2e: ticking a new blog
post as "published" left its page disabled, so the post was missing from /blog and its URL
was 404. The sync now covers the published switch in both directions.

## Article format (long-form text without HTML)

Blog bodies are one string per locale in a tiny markup: `## h2`, `### h3`, `- bullets`,
`1. numbered`, `> quote`, `**bold**`, `*italic*`, `[label](https-or-/path)`,
`![alt](media:<id> "caption")`. One linear parser with hard limits (characters, blocks,
list items, inline nesting depth 4) produces a typed tree. Unclosed markers stay literal text.
Links pass `isSafeCmsUrl`. Photos are referenced by library id only. The React renderer and
the Worker snapshot share this parser. Remember that media referenced from article text
counts as "visible" for publication-gated serving.

## uiCopy (every small interface string)

Keep a registry: `{key, label: Localized, group: Localized, defaults: Localized}`.
`copyText(doc, key, lang, vars)` returns the stored value or the default and replaces `{count}`
placeholders. The editor lists registry keys with human labels and groups and has a "Reset to
default" button. Unknown keys go under "Advanced / legacy", because editing those changes
nothing visible. Make **every** hard-coded string a registry key. Owners notice the one they
cannot change.
