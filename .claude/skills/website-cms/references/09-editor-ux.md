# 09 — The editor (`/admin`)

The owner is not a developer. Most production fixes after launch were about the editor's
*language* and *safety*, not its features. Templates: `templates/src/admin/admin-api.ts`,
`templates/src/admin/unsaved-copy.ts`.

## Loading

- `/admin` is a route in the same SPA. `import('../admin/AdminApp')` is **lazy**, so the
  editor code never ships to visitors. The public renderer is reused for the preview.
- On mount: `GET /api/admin/content`. A 401 shows a "Sign-in required" screen (no PIN, no
  stored credential). Other errors show a plain message with Reload.
- **Empty database:** if `document === null`, show a single clear action, **"Load the
  current website content"**, which validates `createCmsSeed()` and saves it as a private
  draft (`expectedVersion` = the current version). Explain that visitors see no change until
  Publish. Without this, a fresh production database shows "No draft is stored yet" and
  nothing to click. That happened at the first launch.

## Layout

- Top bar: page picker (search plus "All pages & add a page"), language tabs using full
  names (English / Français / Español, never raw codes), status pill, **Save draft**,
  **Publish**, Close.
- Workspaces (one mounted at a time): *Page sections* · *Page settings* (title, web address,
  Google appearance) · *Experiences & stories* (products, posts, team, FAQ, reviews) · *Photo
  library* · *Design & style* (theme tokens) · *Site settings* (contact, menu, footer,
  interface texts) · *History & backups*.
- Layout toggle: Split view / Editor only / Preview only. Panels inside a section: Text &
  content · Photos · Layout (variant) · Advanced details (collapsed, ids, technical fields).
- Product forms are grouped in tabs (Basics · Price & practical · Itinerary · Included ·
  Photos · Policies & meeting point). Only the active tab is mounted, the last tab is
  remembered, and a tab with errors shows a count.

## Live preview

- An iframe with `sandbox="allow-same-origin"` (no scripts) that the parent React tree
  renders into through a portal, using `CmsPreviewProvider` (the same renderer, draft data,
  no fetching). Frame CSS is static. No draft value is ever serialized into HTML/CSS/URLs.
- Modes: **Select sections** (hover outline + label from `data-section-id`, click selects the
  section in the editor and focuses its first field) and **Browse preview** (links navigate
  between pages *inside the preview*; contact/booking actions are disabled; a plain left
  click is distinguished from ctrl/meta).
- Desktop/mobile widths, scaled to fit. Unpublished pages are labeled "not public".
- Debounce: the preview settles about 250 ms after the last keystroke, then renders with
  `useDeferredValue`.

## Save / Publish / History

- **Dirty tracking:** reference inequality with the last loaded or saved draft while typing
  (cheap). A deep `JSON.stringify` comparison runs only after a 400 ms pause, or on demand.
- **Save draft:** validate client-side (the same validator) on the *save shape* (for example
  the slimmed archive) and send `PUT draft {expectedVersion, document}`. If the content is
  identical to what is saved, skip the request. Show friendly errors that name each field in
  words.
- **Publish:** opens a dialog that loads the live revision (cached by revision number) and
  shows a **"what changed" summary** in plain language, grouped by area: pages (sections
  changed/added/removed/moved, page settings), tours/products (price changed), blog,
  people, settings, design, photos. Confirm, then save if dirty, then
  `POST publish {expectedVersion}`.
- **409 version_conflict:** reload the server draft and explain: "Someone else saved at the
  same time, so we loaded the latest version instead of overwriting it. Your last edits were
  not saved — please make them again." The local unsaved copy still holds them.
- **History:** a readable list ("15 Nov 2026, 22:55 — Published — owner@example.com",
  "Rolled back to version 41", "Automated test" for `service:` actors, "Editor" for opaque
  ids). It marks *live* and *current draft*, and refreshes on open and after each write.
  Rollback asks for confirmation. Export/import of the draft JSON is in an advanced
  disclosure, and **import never publishes**: it becomes an unsaved draft after validation.
- **Leaving:** a `beforeunload` guard when dirty/uploading/busy, and a confirm on in-app
  navigation (dispatch a cancelable `cms-before-navigation` event from the router).
- **One action at a time:** `busyRef` blocks a double Save/Publish. Disable save, publish and
  rollback while a photo uploads or an import is parsed.

## Local unsaved copy (safety net)

- About 1 s after typing pauses, and on `pagehide`/`visibilitychange`/`beforeunload`, write
  `{v:1, baseVersion, savedAt, json}` to localStorage. Every storage call is in try/catch
  (private mode, quota).
- On load, if a copy exists and differs from the server draft (compare in the save shape),
  show a banner "Unsaved changes from <date> were found — Restore / Discard". If its
  `baseVersion` is older than the server version, say so ("Restore anyway"). Restoring loads
  it on top of the *current* version, so the next save is still compare-and-swap.
- Edits typed while the banner is open go to a **pending** slot. The older copy is never
  overwritten. When the owner settles the banner, the pending copy is promoted.
- Clear the copy after a successful save.

## Plain language (every message in every editor language)

- Map **every** API code and network failure to a sentence that says what happened, whether
  work is safe, and what to do. Keep the raw code in `title`/`data-code` for support. Examples:
  - `cms_request_rate`: "You are saving too often. Wait about a minute, then try again.
    Your changes are still here."
  - `cms_revision_storage_budget`: "The saved-versions history is full … nothing was lost.
    Please contact support."
  - `network_error`: "Cannot reach the website. Check your internet connection … Your
    changes are still here."
- Translate validator paths into words: "Page 'About' → section 3 (Photo gallery) → photo 2
  → description (Français)". Section types get friendly names (hero → "Introduction",
  richText → "Text & story", cta → "Call to action").
- Field hints where owners struggle: a live Google length counter on SEO title (N/42) and
  description (N/155) with tips; "This layout does not display a photo" when the chosen
  variant ignores images; price help ("Save draft keeps it private; only Publish changes the
  public site").
- Hide technical fields (ids, provenance, legacy keys) under *Advanced*. They stay editable
  but out of the way. Remove fields that the public site does not read, or label them as
  fallback-only.

## Editing safety rules

- IDs are read-only. Creating or duplicating allocates a new id (`nextEditorId(items,
  'blog-post')` gives `blog-post`, then `blog-post-2`, …). Readable stems beat `item-7`.
- Deleting a page that is referenced (nav, cards, links) hides it instead, or cleans the
  references explicitly with a notice. The home page cannot be removed.
- The price tool edits the canonical price. It shows which pages share the price, lists
  manual currency estimates that never auto-convert, requires an explicit decision when two
  stored prices disagree, and must be applied or cancelled before Save/Publish.
- Photos: choose from the library (search, "show more"), upload with alt text in every
  language, and use private previews for uploads.
- Blog editor: a formatting toolbar that inserts the safe article markup, a live article
  preview, a date picker (ISO), and a cover picker from the library. The `published` switch
  drives the post's page visibility.

## Performance on phones (measured on Pixel 7 with 4× CPU throttling)

Before the fixes: about 300 ms per keystroke and about 700–1000 ms to switch pages. After:
about 35–50 ms per keystroke and about 110 ms per switch. The fixes:
- Render only the active workspace/tab. Collapsed collections mount their items lazily
  (`LazyDetails`).
- `React.memo` field components with stable callbacks (`useStableCallback`). Immutable path
  updates (`setEditorPath`) so unchanged subtrees keep identity.
- Debounce plus `useDeferredValue` for the preview. Never stringify the whole document per
  keystroke.
