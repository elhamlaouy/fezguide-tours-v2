# Go-live checklist

Record date, who ran each step, and the evidence. Steps are in order.

## Before
- [ ] Owner decisions recorded (editor emails, hostnames, locales, billing/R2 acceptance, scope of "editable").
- [ ] Coverage matrix complete: every visible field → path → control → renderer → test.
- [ ] `npm run lint`, `npm test`, `npm run build` pass on the release commit. Commit:
- [ ] Local workerd preview: editor edit → save → reload → publish → public check → rollback, in every locale.
- [ ] Phone check (390 px) of the editor and the 5 most visited pages, every locale.
- [ ] `checklists/security.md` filled in.

## Provision
- [ ] D1 created (prod + preview), ids in `wrangler.toml`.
- [ ] R2 buckets created (prod + preview), private.
- [ ] Images binding enabled; rate-limit namespace ids unique.
- [ ] Access application(s): editor paths on every hostname, allow policy = the editor emails, session length agreed. AUD copied to `ACCESS_AUD`.
- [ ] GitHub secrets `CLOUDFLARE_API_TOKEN` (least privilege) and `CLOUDFLARE_ACCOUNT_ID`.

## Deploy
- [ ] CI applied migrations, then deployed the Worker. Run link:
- [ ] Real owner login on the live editor (email code) works. Who/when:
- [ ] Empty database → "Load the current website content" → draft saved → reviewed in preview → published.
- [ ] Public site renders from the published document; pages match the previous site.

## Domain
- [ ] Custom domain attached to the Worker; old host/deployment detached only after verification.
- [ ] www → apex 301; editor-only host (if any) redirects page routes to `/admin` and has `Disallow: /`.
- [ ] `curl` without JS for each sitemap URL: one h1, title, description, canonical, hreflang, valid JSON-LD.
- [ ] `/sitemap.xml`, `/robots.txt`, `/llms.txt` correct; unknown routes 404 with noindex.
- [ ] Search Console: property verified, sitemap submitted.

## After
- [ ] Owner did a full journey alone on a phone: edit text, swap a photo, change a price, publish, roll back.
- [ ] Backup export downloaded and stored privately; restore tested on preview.
- [ ] Free-plan budget reviewed (requests/day, D1 rows/storage, R2 ops, Images transforms).
- [ ] Temporary e2e tokens/allowlist entries removed.
- [ ] Owner quick guide delivered. Handoff doc lists what works, what is not verified, and how to get help.
