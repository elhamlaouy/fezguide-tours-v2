# 11 — Recovery, backups and changing live content safely

Template: `templates/worker/cms-recovery.ts`.

## Backup export — `GET /api/admin/recovery/backup`

Format `cms-backup-v1`:
```json
{ "format": "cms-backup-v1",
  "state": { "version": 170, "draftRevision": 170, "publishedRevision": 170 },
  "revisions": [{ "version": 1, "kind": "draft", "actor": "…", "createdAt": "…", "sourceRevision": null,
                  "document": {…}, "sha256": "<hex of JSON.stringify(document)>" }],
  "media": [{ "key": "upload-….jpg", "bytes": 12345, "sha256": "…" } | { "key": "…", "missing": true }] }
```
- It checks the durable budget row **before** loading every revision (413 if over the bounds).
  Limits: ≤1000 revisions, about 31 MiB of document JSON (32 MiB request cap).
- The media manifest covers uploads referenced by **any** retained revision. An upload
  referenced only by superseded revisions that was cleaned up is listed as `missing`.
  Uploads needed by the current draft or published revision must exist.
- The JSON does **not** contain image bytes. Download each object through the protected
  `/api/admin/media/<key>` for a complete offsite copy.
- It uses the recovery budget (6/hour per identity), so do not loop it in tests.

## Restore — `POST /api/admin/recovery/restore {backup, revision, expectedVersion}`

All checks finish before a single write: format, unique and contiguous versions, valid
pointers, `sourceRevision` earlier than the version, each document validated with the
current validator, each sha256 equal, the manifest exactly equal to the referenced keys, and
every non-missing object present in R2 with identical bytes and hash. Then **one draft save**
of the chosen revision. It never moves the published pointer and never trusts publication
state from a file. The owner previews and publishes normally.

## Orphan dry-run — `GET /api/admin/recovery/orphans`

It lists `uploads/` objects older than 7 days that no retained revision references, with
`deleted: 0`. Deletion is a separate, owner-approved, offline operation that does a fresh
complete reference check.

## Local stopped-state snapshots (dev)

A script copies the local Miniflare state directory (D1 SQLite + R2 blobs) to a **new**
directory with a SHA-256 manifest. It refuses overlapping, existing, symlinked or special
paths, and only works while the preview is stopped. Restoring goes into a new directory and
the preview is started on it. Never commit snapshots; they contain private history.

## Changing the already-published document without the editor ("live patch")

Sometimes a structural change must reach production content (a new FAQ page plus a footer
link, a data migration) and the owner should not rebuild it by hand. **The seed only
builds fresh databases. It never changes a live one.** Do it like this:

1. A **pure, idempotent** function `patch(document) → document` in `src/cms/live-patches.ts`,
   built from the same builders as the seed (for example `buildFaqPage()` in its own module,
   used by both), so they cannot drift.
2. A script that reads the exported live document (`GET /api/cms/document` or the admin
   export), applies the function, validates it exactly as the Worker would (full validation,
   and the parsed-JSON path, size limit and idempotence), and writes:
3. **Guarded apply SQL** that mirrors `CmsStore.append`: one `INSERT … SELECT` of revision
   `base+1` (kind `publish`, a recognizable `actor` such as `assistant-patch`,
   `source_revision = base`) using SQLite JSON functions on the stored document
   (`json_insert(r.document, '$.pages[#]', json(:page))`, `json_set(... '$.footer.links[i]' ...)`),
   followed by the pointer UPDATE. **Both statements are guarded**: they do nothing unless
   `version = draft_revision = published_revision = base` (no newer save, no unpublished
   draft) and the change is not already present. Run both in **one** D1 call.
4. **Guarded rollback SQL**: a new `rollback` revision `base+2` that copies revision `base`,
   which runs only while the patch is still the live, unedited revision. A later owner save
   makes it a no-op instead of discarding their work.
5. A test proves that the function result and the SQL result are byte-identical on a real
   SQLite with the migrations applied.

Apply with `wrangler d1 execute <db> --remote --file apply.sql`, then check
`/api/cms/document` and the affected pages. Revisions written this way appear in History
with the patch actor.

## Operator backstops

- D1 Time Travel restores the whole database to a point in time (last resort; it affects all
  tables).
- Rollback in the editor is the normal undo. It is itself a new revision, so a rollback can
  be undone too.
- Retention keeps the newest 100 revisions plus anything the current state depends on. Tell
  the owner that much older history is not kept, and export backups before big changes.
