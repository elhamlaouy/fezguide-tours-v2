# 07 — Public rendering (React)

## Loading the document (no flash, no draft leaks)

1. The Worker embeds the projected published document in the HTML:
   `<script id="cms-published-document" type="application/json">{"scope":{"version":1,"pageId":"…","language":"en"},"document":{…}}</script>`
   (escaped with `safeJson`, see 08).
2. `readPublishedSnapshot()` runs **before React's first paint** (as the `useState`
   initializer). It validates the envelope strictly (only `scope` and `document` keys, scope
   keys exact) and validates the document. If the scope's page is not the current URL's page,
   it returns null. It never reinterprets a broken envelope as a full site.
3. If there is no snapshot, `fetchPublishedDocument()` calls `GET /api/cms/document`. If
   that also returns nothing (no publish yet, error), the app lazy-loads the **legacy/fallback
   content** and renders the old site. Keep the fallback code in a lazy chunk so it costs
   nothing once the CMS is live.
4. A valid published document is authoritative. Never merge source defaults over it, and
   never "protect" fields by overwriting them with hard-coded values. (The old site forced
   phone/email/prices back to source values, which made them impossible to edit.)

To keep the HTML small, the embedded snapshot can be **scoped**: the current page is kept in
full, and other pages are trimmed to what cards and nav need (card grids, the first
paragraph). Navigating to another page that is not in the scope triggers a full document
fetch (`requiresDocumentNavigation`).

## Two rendering strategies (often both on one site)

**A. Generic sections.** `PageRenderer` maps `page.sections` (enabled only, in order) to
`SectionRenderer` components by `type` and `variant`. Use this for new pages the owner creates.

**B. Approved layouts (keep an existing design pixel-for-pixel).** Keep the hand-built page
components and bind content into them by section id:

```tsx
<ApprovedContentProvider document={doc} page={page} language={lang}>
  <ApprovedSections>                       {/* reorders children by the page's section order */}
    <ApprovedSection id="hero"><Hero …/></ApprovedSection>   {/* hides if disabled, adds data-section-id */}
    <ApprovedSection id="gallery"><Gallery …/></ApprovedSection>
  </ApprovedSections>
</ApprovedContentProvider>
// inside components: const { section } = useApprovedContent(); const hero = section('hero','hero');
```

A known list `SECTION_IDS[pageId]` says which ids the approved layout renders. Sections the
owner adds beyond that list render through the generic renderer after them. Each approved
page component is `React.lazy` and can be preloaded for SSR tests. This is how the redesign
risk was removed: the seed reproduces the exact old content, and golden tests compare.

Both strategies put `data-section-id`, `data-section-type` and `data-variant` on each section
root. The editor's live preview uses these to make sections clickable.

## Shared render utilities (`src/cms/render-utils.ts`)

- `localizedText(value, lang)`: the requested language, with an explicit fallback policy
  (see 10).
- `isPublicPage(doc, page)`: enabled, its product published (for product pages), not a hidden
  blog post. `pageLocaleAvailable(doc, page, lang)` additionally requires a non-empty title in
  the resolved language.
- `visibleLink(doc, link)`: enabled, and the target page is public or the href is safe.
- `resolveImage(doc, image, lang)` returns `{src, alt, caption, width, height, objectPosition
  from focalPoint, portrait}`. It returns `undefined` for unknown media or an unsafe src. (The
  editor preview may resolve private `/api/admin/media/` URLs; the validator never lets them
  be saved.)
- `formatPrice(product, lang)`: currency symbol plus a localized basis ("per person").
- `themeStyle(theme)`: a fixed set of CSS custom properties. Colors are clamped to `#rrggbb`,
  numbers bounded, enums mapped to values:

```ts
'--cms-primary', '--cms-accent', '--cms-background', '--cms-text', '--cms-font', '--cms-font-scale',
'--cms-container', '--cms-section-gap', '--cms-radius', '--cms-button-radius', '--cms-button-bg',
'--cms-button-text', '--cms-card-border'
```
CSS reads only these variables. Never generate class names from content (Tailwind cannot see
dynamic classes anyway).

## Links

One `InternalLink` component renders a real `<a href={pagePath(...)}>`. A plain left click
is intercepted for SPA navigation (`history.pushState`, scroll to top, SEO head update via
`applyRouteSeo`). Ctrl/meta/middle clicks behave natively. Real anchors are needed for
crawlers, accessibility and the "open in new tab" habit. External links get
`rel="noopener noreferrer" target="_blank"`.

`resolveRoute(new URL(location.href), doc)` is the single source of truth on load and on
`popstate`. Do not keep route state only in `history.state`.

## Layout robustness against owner edits

Owner-edited labels are longer than the designer's. Production bug: the French/Spanish
navbar overflowed at 1024–1366 px and pushed the booking button off-screen. Fix: the header
measures itself before paint (`useLayoutEffect`) and steps down from normal spacing to tight
spacing to the hamburger menu. Test every locale at 390, 1024, 1280 and 1600 px for
horizontal overflow (`document.documentElement.scrollWidth <= innerWidth`).

Also: hide empty decorative blocks when the owner clears their text (for example, empty trust
badges should not render as empty pills).

## Deploy-safety in the SPA

After a deploy, an open tab may request a lazy chunk that no longer exists. Handle
`vite:preloadError` by reloading once, with a 30 s sessionStorage guard against reload loops.

## Single brand credit / fixed elements

If a footer credit or legal line must always show exactly once, render it in code and filter
out any CMS link that duplicates it (`isAtlasCreditLink` pattern).
