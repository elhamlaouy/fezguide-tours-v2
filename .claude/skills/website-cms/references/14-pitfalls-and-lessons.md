# 14 — Pitfalls and lessons (real incidents)

Each row is something that happened while building or running this CMS. Read this list
before shipping and check your build against it.

| # | Symptom | Root cause | Fix / rule |
|---|---|---|---|
| 1 | Real owner always got 401 though Access worked | `fetch(..., {redirect:'error'})` throws in workerd (Node accepts it); the verifier denied on any exception | Use `redirect:'manual'` and reject non-OK. Run one native workerd proof of every platform call; injected-fetch tests miss runtime option checks |
| 2 | Every save after a migration returned 409 although it was stored | D1 includes AFTER-INSERT trigger updates in `meta.changes`; code required exactly 1 | Insert: `changes >= 1`; pointer update: `=== 1`. Test with trigger-inclusive change counts |
| 3 | Editor showed "No draft is stored yet" with nothing to click on the fresh production DB | Reset migration emptied the store; the editor had no bootstrap path | "Load the current website content" button saves the validated seed as a private draft |
| 4 | Intermittent "Worker exceeded resource limits" (error 1102) | Each public view and editor load re-validated and re-projected a 650 KB document (12–22 ms CPU) on Workers Free (10 ms) | Validate on write only; trusted reads; cached public projection per isolate keyed by published revision; one serialization per save; fast parsed-JSON safety check |
| 5 | Owner blocked: `cms_revision_storage_budget` | 24 MiB cap ≈ 37 saves of a 650 KB document | Size the cap from the real document size (300 MiB) **and** add automatic retention (newest 100 + referenced) with a refund trigger |
| 6 | New blog post marked "published" was missing from /blog and its URL 404 | Post↔page sync ignored the `published` switch | Entity changes propagate to their page at authoring time, both directions; e2e adds a post in every locale and checks /blog, its URLs and rollback |
| 7 | `/.env`, `/wp-login.php`, missing images and old JS chunks returned the homepage with 200 | SPA `not_found_handling = "single-page-application"` | `not_found_handling="none"`; Worker serves the app shell only to page-style routes; file-like/reserved paths get real 404 noindex |
| 8 | Open tabs broke after a deploy | Lazy chunk names changed | `vite:preloadError` → reload once with a 30 s sessionStorage guard |
| 9 | French/Spanish navbar overflowed on laptops, booking button off-screen | Longer owner-edited labels vs a fixed breakpoint | Header measures itself before paint and steps down spacing → compact menu; test all locales at 390–1600 px |
| 10 | Cloudflare Web Analytics silently recorded nothing; console error on every page | CSP `script-src 'self'` blocked the auto-injected beacon | Allow exactly `static.cloudflareinsights.com` (script) and `cloudflareinsights.com` (connect); never `unsafe-inline` |
| 11 | Phone, owners, Tripadvisor details could not be edited | Old context code forced "protected" source values over remote data | A valid published document is authoritative; fallback only when there is none |
| 12 | Typing lagged about 300 ms per key on phones | Whole editor and preview re-rendered per keystroke | Mount only the active workspace/tab, lazy lists, memoized fields, debounced and deferred preview |
| 13 | Owner confused by codes like `invalid_document` and raw field paths | Developer-facing messages | Every code becomes a sentence in every editor language; paths become words; raw code only in a tooltip |
| 14 | A stale "unsaved copy" was offered although nothing differed | Compared the full shape with the slimmed save shape | Compare in the exact shape the editor saves |
| 15 | The post excerpt appeared twice on post pages | An enabled excerpt section rendered again through the generic path | Approved layouts declare the section ids they render; generic rendering covers only the rest |
| 16 | A JPEG with its scan data removed was accepted | The decoder tolerated it and re-encoded a blank image | The structural preflight requires scan entropy before EOI; keep the corrupt sample as a regression |
| 17 | Preview KV pointed at production data | Copied `[previews]` block | Separate preview resources for every binding, checked by a test that pins the ids |
| 18 | Hard-coded test fixtures broke when migration 0003 arrived | Fixtures applied a fixed migration list | Fixtures apply every file in `migrations/` in order |
| 19 | Temporary e2e service token remained allowed | Forgotten cleanup | Treat the token allowlist entry as temporary; remove it in the same PR series, and check after the run |
| 20 | Soft brand duplication (two "Powered by" credits) | Owner added the credit as a footer link too | Fixed elements are rendered in code; matching CMS links are filtered |
| 21 | Prices disagreed between card and detail | Price copied in two places | One canonical price; mirrors (if any) checked by a separate agreement check that the editor resolves explicitly |
| 22 | A huge document made backup export fail | Export materialized all revisions over the memory/request bound | Check the durable budget row before loading; bounded export; retention; D1 Time Travel as backstop |

## General lessons

- **Validate on write, trust immutable storage on read.** It costs less CPU and is equally
  safe when triggers forbid updates.
- **Make the database enforce the invariants** (immutability, budgets, retention). Code
  paths multiply, and a later "quick fix" script would otherwise bypass them.
- **Fail closed, explain kindly.** The server denies with a code. The editor explains what
  happened, whether the work is safe, and what to do next.
- **Never let the seed touch a live database.** Ship content changes to production as a pure
  patch plus guarded SQL plus a rollback script.
- **Exercise the owner's real journey end-to-end** (add a post, publish, check the public
  URL in each language, roll back). Most bugs found after launch were integration bugs that
  unit tests could not see.
- **Write down what was not verified.** Local workerd is not production. A synthetic identity
  is not an Access login. An Images test double is not the real decoder.
