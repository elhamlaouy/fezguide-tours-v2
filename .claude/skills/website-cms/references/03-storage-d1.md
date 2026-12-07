# 03 — Storage on D1

Template: `templates/migrations/0001_cms_core.sql` (the consolidated final schema) and
`templates/worker/cms-store.ts`.

## Tables

| Table | Role |
|---|---|
| `cms_revisions(version PK, document JSON TEXT, kind draft/publish/rollback, actor, created_at, source_revision FK)` | Append-only history. `CHECK(json_valid(document) AND json_type(document)='object')` |
| `cms_documents(id=1, version, draft_revision FK, published_revision FK)` | The single pointer row (one site per database) |
| `cms_revision_budget(id=1, revision_count, document_bytes)` | Exact running totals, maintained by triggers |
| `cms_request_budgets(actor, bucket, reset_at, used)` | Fixed-window rate limits; `actor=''` holds the site-wide row |
| `cms_upload_reservations(id, actor, created_at, bytes, state pending/stored/released, object_key UNIQUE)` | Durable photo budget and per-identity upload rate |

## Triggers (the database enforces the rules even if code has a bug)

- `cms_revisions_no_update`: any UPDATE aborts, so revisions are immutable.
- `cms_revisions_no_delete`: a DELETE aborts unless the row is **old history**: not among the
  newest 100, not the current draft, not the published revision, and not a revision that
  another one names as `source_revision`.
- `cms_revisions_budget_check` (BEFORE INSERT): aborts with `cms_revision_storage_budget` if
  the count would exceed 1000 or the total document bytes would exceed the cap.
- `cms_revisions_budget_charge` (AFTER INSERT) and `cms_revisions_budget_refund` (AFTER
  DELETE) keep the totals exact.

**Sizing the byte cap.** Divide by your real document size. A 24 MiB cap allowed only about
37 saves of a 650 KB document, and the owner was blocked in production. D1 Free allows
500 MB per database, so 300 MiB plus retention of the newest 100 revisions is comfortable.
Pick the cap after measuring `length(CAST(document AS BLOB))` of the seed.

## The compare-and-swap append (heart of the system)

```ts
const version = expectedVersion + 1;
const results = await db.batch([
  db.prepare(`INSERT INTO cms_revisions (version, document, kind, actor, created_at, source_revision)
    SELECT ?, ?, ?, ?, ?, ? FROM cms_documents WHERE id = 1 AND version = ?
    AND EXISTS (SELECT 1 FROM cms_revision_budget WHERE id = 1)`)
    .bind(version, raw, kind, actor, nowIso, source, expectedVersion),
  db.prepare(`UPDATE cms_documents SET version = ?, draft_revision = ?,
    published_revision = CASE WHEN ? = 'draft' THEN published_revision ELSE ? END
    WHERE id = 1 AND version = ? AND EXISTS (SELECT 1 FROM cms_revisions WHERE version = ?)`)
    .bind(version, version, kind, version, expectedVersion, version),
]);
// D1 counts the AFTER INSERT trigger's UPDATE in meta.changes → check ">= 1", not "=== 1"
if (results[0].meta.changes < 1 || results[1].meta.changes !== 1) throw 409 version_conflict;
```

Why it is correct: both statements re-check `version = expectedVersion` inside one
transaction (`db.batch` is atomic). A stale writer inserts 0 rows and updates 0 rows. A
concurrent winner makes the second statement's `EXISTS` fail for the loser. No preflight
read can race.

Other rules:
- `publish(expectedVersion)` reads the current draft and appends it as kind `publish` with
  `source_revision = draftRevision`. It returns 409 `draft_missing` when there is no draft.
- `rollback(revision, expectedVersion)` **re-validates** the old document with the current
  validator (old content must still be valid today), then appends it as kind `rollback`.
- Restore from backup always appends a **draft**. It never moves the published pointer.
- After each successful append, prune old history (best-effort; a prune failure never fails
  the save):

```sql
DELETE FROM cms_revisions
WHERE version <= (SELECT version FROM cms_documents WHERE id = 1) - 100
  AND version NOT IN (SELECT draft_revision FROM cms_documents WHERE id = 1 AND draft_revision IS NOT NULL)
  AND version NOT IN (SELECT published_revision FROM cms_documents WHERE id = 1 AND published_revision IS NOT NULL)
  AND version NOT IN (SELECT source_revision FROM cms_revisions WHERE source_revision IS NOT NULL);
```

- Map the trigger error message `cms_revision_storage_budget` to HTTP 507. Do not pass the
  rest of the provider message through.

## Reads are cheap on purpose

Stored revisions were fully validated when written, and the triggers keep them immutable.
Reads (`/api/admin/content`, revision view, publish, backup) therefore only `JSON.parse` and
check the shape (`object` with a `pages` array). Re-validating 650 KB on every editor load
cost more than 10 ms CPU and caused Cloudflare error 1102 in production.

## Request budgets (authenticated API)

`consumeCmsRequest(db, subject, bucket)` uses one atomic batch of three statements:
1. delete expired subject rows
2. an UPSERT that charges the identity row **only if** the site row has capacity and the
   identity is under its limit (and the active-row cap of 256 holds)
3. an UPDATE that charges the site row **only if** `changes() = 1` from the previous statement

The time comes from SQLite `unixepoch()`, never from request headers. Limits that worked:

| bucket | per identity | site | window |
|---|---|---|---|
| read (content, revisions, private media) | 300 | 600 | 60 s |
| write (draft, publish, rollback, validate, upload) | 60 | 120 | 60 s |
| recovery (backup, orphans, restore) | 6 | 12 | 3600 s |

Admission runs after auth, origin and method checks and **before** reading the body, so a
flood of large bodies is cut off cheaply. Denials return `429 {"error":"cms_request_rate"}`
with `Retry-After`. A missing table returns a generic 503 (fail closed).

## Migrations discipline

- Apply migrations **before** deploying the Worker that needs them (the CI order is migrate,
  then deploy). New code fails closed (503) when its tables are missing.
- Never rewrite an applied migration. Add a new one (`DROP TRIGGER IF EXISTS ...; CREATE
  TRIGGER ...`).
- A "reset" migration (`DROP TABLE IF EXISTS`) is acceptable only on a database that holds
  no real content. Say so in its header comment.
- Every test fixture should apply **all** migrations in order (read the directory), not a
  hard-coded list. A fixture that applied only 0001 broke after 0003 added the budget table.
- D1 Time Travel (point-in-time restore) is the operator's backstop for the whole database.
  Mention it in the ops docs.
