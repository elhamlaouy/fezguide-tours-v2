-- CMS core schema (consolidated final form of the production migrations).
-- Apply BEFORE deploying the Worker that uses it (CI: migrate, then deploy).
-- Never edit this file after it has been applied anywhere: add 0002_..., 0003_... instead.
PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Revisions: append-only JSON documents. Publication moves a pointer.
-- ---------------------------------------------------------------------------
CREATE TABLE cms_revisions (
  version INTEGER PRIMARY KEY CHECK (version > 0),
  document TEXT NOT NULL CHECK (json_valid(document) AND json_type(document) = 'object'),
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'publish', 'rollback')),
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 256),
  created_at TEXT NOT NULL,
  source_revision INTEGER REFERENCES cms_revisions(version)
);

-- One site per database: a single pointer row.
CREATE TABLE cms_documents (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
  draft_revision INTEGER REFERENCES cms_revisions(version),
  published_revision INTEGER REFERENCES cms_revisions(version)
);
INSERT INTO cms_documents (id, version) VALUES (1, 0);

-- Revisions are never updated.
CREATE TRIGGER cms_revisions_no_update BEFORE UPDATE ON cms_revisions
BEGIN SELECT RAISE(ABORT, 'CMS revisions are immutable'); END;

-- Retention: only OLD history may be deleted. Never the current draft/published revision, never one of the
-- 100 most recent, never one a kept revision points to. (Keep 100 in sync with REVISION_RETENTION in cms-store.ts.)
CREATE TRIGGER cms_revisions_no_delete BEFORE DELETE ON cms_revisions
BEGIN
  SELECT CASE WHEN
    OLD.version > (SELECT version FROM cms_documents WHERE id = 1) - 100
    OR OLD.version IN (SELECT draft_revision FROM cms_documents WHERE id = 1 AND draft_revision IS NOT NULL)
    OR OLD.version IN (SELECT published_revision FROM cms_documents WHERE id = 1 AND published_revision IS NOT NULL)
    OR EXISTS (SELECT 1 FROM cms_revisions r WHERE r.source_revision = OLD.version)
  THEN RAISE(ABORT, 'CMS revisions are immutable') END;
END;

-- ---------------------------------------------------------------------------
-- Revision storage budget (exact running totals maintained by triggers).
-- Size the byte cap from your real document: cap / doc size = saves before retention must keep up.
-- 314572800 = 300 MiB (D1 Free allows 500 MB per database). Count cap 1000.
-- ---------------------------------------------------------------------------
CREATE TABLE cms_revision_budget (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  revision_count INTEGER NOT NULL CHECK (revision_count >= 0),
  document_bytes INTEGER NOT NULL CHECK (document_bytes >= 0)
);
INSERT INTO cms_revision_budget
  SELECT 1, COUNT(*), COALESCE(SUM(length(CAST(document AS BLOB))), 0) FROM cms_revisions;

CREATE TRIGGER cms_revisions_budget_check BEFORE INSERT ON cms_revisions
BEGIN
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM cms_revision_budget WHERE id = 1
    AND revision_count < 1000 AND document_bytes + length(CAST(NEW.document AS BLOB)) <= 314572800)
    THEN RAISE(ABORT, 'cms_revision_storage_budget') END;
END;
CREATE TRIGGER cms_revisions_budget_charge AFTER INSERT ON cms_revisions
BEGIN
  UPDATE cms_revision_budget SET revision_count = revision_count + 1,
    document_bytes = document_bytes + length(CAST(NEW.document AS BLOB)) WHERE id = 1;
END;
CREATE TRIGGER cms_revisions_budget_refund AFTER DELETE ON cms_revisions
BEGIN
  UPDATE cms_revision_budget SET revision_count = revision_count - 1,
    document_bytes = document_bytes - length(CAST(OLD.document AS BLOB)) WHERE id = 1;
END;

-- ---------------------------------------------------------------------------
-- Authenticated request budgets (fixed windows). actor = '' is the site-wide aggregate row.
-- ---------------------------------------------------------------------------
CREATE TABLE cms_request_budgets (
  actor TEXT NOT NULL CHECK (length(actor) <= 256),
  bucket TEXT NOT NULL CHECK (bucket IN ('read', 'write', 'recovery')),
  reset_at INTEGER NOT NULL,
  used INTEGER NOT NULL CHECK (used >= 0),
  PRIMARY KEY (actor, bucket)
);
INSERT INTO cms_request_budgets VALUES ('', 'read', 0, 0), ('', 'write', 0, 0), ('', 'recovery', 0, 0);

-- ---------------------------------------------------------------------------
-- Upload reservations: durable, including uploads never added to a document (orphans still count).
-- ---------------------------------------------------------------------------
CREATE TABLE cms_upload_reservations (
  id TEXT PRIMARY KEY,
  actor TEXT NOT NULL CHECK (length(actor) BETWEEN 1 AND 256),
  created_at INTEGER NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'stored', 'released')),
  object_key TEXT UNIQUE
);
CREATE INDEX cms_upload_actor_time ON cms_upload_reservations(actor, created_at);
CREATE INDEX cms_upload_state ON cms_upload_reservations(state);
