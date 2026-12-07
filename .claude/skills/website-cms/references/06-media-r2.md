# 06 — Photo uploads (R2 + Images)

Templates: `templates/worker/media.ts`, `templates/worker/media-budget.ts`.

## Upload protocol

`POST /api/admin/media`
- Body: the **raw file bytes** (no multipart, no base64).
- `Content-Type`: exactly `image/jpeg`, `image/png` or `image/webp`. Any `Content-Encoding`
  returns 415.
- `X-CMS-Metadata`: `encodeURIComponent(JSON.stringify({alt, caption?, title?}))`. Each value
  is a localized object with **exactly** the configured locales. `alt` is required (it may be
  empty for decorative photos), ≤500 characters; caption ≤2000; no `<>` or control
  characters; decoded size ≤8 KB; header ≤24 KB.
- Response 201: `{media: {id:'upload-<uuid>', src:'/media/upload-<uuid>.<ext>', alt, caption?, width, height, source:'cms-upload'}, previewSrc:'/api/admin/media/upload-<uuid>.<ext>', title?}`.
- Uploading does **not** save the draft. The editor appends `media` to `draft.media`, marks the
  draft dirty, and uses `previewSrc` only for thumbnails in the editor (never stored).

## Pipeline (order matters)

1. Auth, origin and `Sec-Fetch-Site` check; write request budget.
2. Validate type and metadata. These are cheap checks done before any reservation.
3. **Reserve** in D1 with one conditional INSERT: per identity ≤30 attempts/hour, total
   stored+pending ≤256 MiB, objects ≤500, charging the worst case (8 MiB) up front.
   Concurrent requests cannot both take the last slot.
4. Read the body with a streamed 8 MiB cap (cancel on overflow; keep 413 even if cancel throws).
5. **Structural preflight** (`inspectMedia`):
   - PNG: signature, CRC of every chunk, IHDR first, IDAT present, IEND last, no
     APNG chunks (`acTL/fcTL/fdAT`).
   - JPEG: SOI/EOI, segment walk, SOF0/1/2 8-bit dimensions, a scan exists **and has entropy
     data** (a JPEG with its scan removed was accepted by the decoder and had to be rejected
     explicitly).
   - WebP: RIFF length equals file size, no `ANIM/ANMF`, VP8/VP8L dims, VP8X canvas equals image.
   - Dimensions ≤8192 per side and ≤12 MP.
6. **Decode + re-encode** with the Images binding (`input(stream).output({format: mime,
   quality: 85, anim: false})`). This strips EXIF/GPS and trailing payloads and proves the
   pixels decode. Check the output content type, cap the output at 8 MiB, and run the
   preflight on the output again.
7. Generate the key `upload-<crypto.randomUUID()>.<ext>`. User filenames are never used.
8. Record the key on the reservation **before** `R2.put` (`markUploadWrite`). Once a put
   has started, a failure is ambiguous (the object may exist), so the reservation stays
   charged until an operator reconciles it. Never auto-release it.
9. `put('uploads/<key>', bytes, {httpMetadata:{contentType}, customMetadata:{uploadedAt}})`.
10. `finishUpload` charges the actual bytes. If anything fails before step 8, release the
    reserved bytes (the rate attempt still counts).

## Serving

- `GET/HEAD /api/admin/media/<key>`: editor only, any stored object (orphans included).
- `GET/HEAD /media/<key>`: public **only if** the published, projected document has a library
  row with that `src` **and** a visible reference to it (`mediaId` or the `src` string outside
  the library, or `](media:<id>)` in a visible published post's article text). This is
  rechecked on each request, so unpublishing or rollback revokes access immediately.
- Key pattern `^upload-[0-9a-f-]{36}\.(jpg|png|webp)$`. A key that does not match returns 404
  JSON and never falls through to the SPA.
- Headers: fixed `Content-Type` from the extension (it must equal the stored type, otherwise
  503), `Cache-Control: no-store`, `nosniff`, `Cross-Origin-Resource-Policy: same-origin`,
  `Content-Disposition: inline`.
- Never enable an R2 public bucket domain.

## Static library photos and responsive images

The original site photos stay in `public/images/...` and enter the seed's media library with
their paths. A build script (`sharp`, serial, content-hash names) writes WebP derivatives to
`public/images/optimized/<hash>.webp` and a JSON manifest. The renderer adds
`srcset`/`sizes` only for manifest entries. Uploads keep a single URL. The Worker preloads
the hero derivative (only fixed manifest paths ever go into HTML attributes).

## Retention

Objects are immutable and never deleted automatically. The orphan route is a **dry run**: it
lists objects older than 7 days that no retained revision references. Deletion needs an
owner-approved policy and a fresh full reference check. Test uploads from e2e runs stay
behind, so list them in the e2e summary and remove them by hand.

## Budget numbers are application limits, not Cloudflare quotas

Before raising them, check the account's real R2, Images and D1 allowances and costs. On the
free Images tier (5,000 unique transformations/month), an upload over the limit fails instead
of being billed. R2 needs the R2 subscription to be enabled (free tier with possible overage).
Get the owner's explicit consent before enabling it.
