# Security checklist

Fill in each line with evidence (test name, command output, screenshot) or "not verified + why".
Do not tick from memory.

## Identity and access
- [ ] Worker verifies the Access JWT itself on `/admin*` and `/api/admin*` (RS256, issuer, audience, exp/nbf, allowlist). Evidence:
- [ ] Missing `ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` / allowlist → 401 (fail closed). Evidence:
- [ ] Anonymous, forged signature, expired, wrong audience, unlisted email → 401. Evidence:
- [ ] Encoded paths (`/%61dmin`, `/api/admin%2F…`) cannot bypass the guard. Evidence:
- [ ] Every hostname that reaches the Worker (apex, www, `app.`, workers.dev, previews) is either gated by the Worker check or redirects. Evidence:
- [ ] JWKS fetch uses `redirect: 'manual'`, a timeout, a size cap and caching; proven once on real workerd. Evidence:
- [ ] No PIN, password, cookie trust, dev flag or localStorage auth anywhere (grep). Evidence:
- [ ] Temporary e2e service tokens removed from the allowlist and from Access after the run. Evidence:

## Writes
- [ ] Every write sends `expectedVersion`; stale writer → 409, zero rows changed. Evidence:
- [ ] Bodies: exact content type, no content-encoding, byte cap on declared and streamed length, fatal UTF-8, exact field set. Evidence:
- [ ] Cross-origin writes rejected (Origin check + Sec-Fetch-Site for uploads). Evidence:
- [ ] Request budgets charged before body reads/validation (read/write/recovery buckets). Evidence:
- [ ] Revisions immutable and retention-protected by triggers (UPDATE/DELETE attempts fail). Evidence:
- [ ] Revision storage budget enforced by trigger; owner sees a clear message when hit. Evidence:

## Content safety
- [ ] Validator: unknown fields, unsafe URLs, broken refs, reserved slugs, oversized values rejected; never rewrites. Evidence:
- [ ] Every rendered URL goes through `isSafeCmsUrl` (renderer, snapshot, SEO). Evidence:
- [ ] No `dangerouslySetInnerHTML`/`innerHTML` with CMS values (grep; `applyRouteSeo` uses only escaped output). Evidence:
- [ ] JSON embedded in HTML uses `safeJson` (`<`, `>`, `&`, U+2028/2029). Evidence:
- [ ] Theme values map only to fixed CSS variables; no CMS class names or style strings. Evidence:
- [ ] JSON-LD describes only visible content (no hidden prices, FAQs or reviews). Evidence:

## Privacy and publication
- [ ] Public `/api/cms/document` returns only the projection of the published revision. Evidence:
- [ ] Hidden pages/products disappear everywhere (nav, cards, grids, sitemap, llms.txt, media alt text). Evidence:
- [ ] Unpublished uploads return 404 publicly; private preview needs identity. Evidence:
- [ ] Uploads: magic bytes + structure preflight, pixel/dimension caps, re-encode, EXIF stripped, SVG/animated rejected, UUID keys. Evidence:
- [ ] R2 bucket has no public access or custom domain. Evidence:
- [ ] No private submissions (bookings, messages, emails) in the content document. Evidence:
- [ ] Errors return `{error: code}` only: no values, identities, provider messages or stacks. Evidence:

## Platform
- [ ] `not_found_handling = "none"`; `/.env`, `/wp-login.php`, missing images/chunks → real 404. Evidence:
- [ ] Security headers on every response (CSP without `unsafe-inline` scripts, HSTS, nosniff, frame-ancestors none). Evidence:
- [ ] Preview deployments use separate D1/R2/rate-limit resources (test pins the ids). Evidence:
- [ ] Rate limiter binding present; `CMS_PUBLIC_RATE_LIMIT_REQUIRED=true` fails closed. Evidence:
- [ ] Secrets only in GitHub/Cloudflare secrets, not in the repo. Evidence:
