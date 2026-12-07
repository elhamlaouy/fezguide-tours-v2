// CMS HTTP API. Order inside the handler matters (references/05): route match -> auth -> origin check ->
// method check -> binding check -> request budget -> body read -> validation -> store. Never reorder for convenience.
import { consumeCmsRequest } from './cms-request-budget';
import { withinByteLimit } from '../src/cms/schema';
import { exportBackup, restoreBackup, orphanDryRun, MAX_BACKUP_BYTES } from './cms-recovery';
import { MEDIA_KEY_PATTERN, uploadMedia, serveMedia, publishedMediaReferenced, type ArticleMediaIds, type CmsMediaEnv } from './media';
import { createAccessVerifier, type AccessVerifierOptions, type CmsAccessEnv } from './cms-auth';
import { CmsError, CmsStore, MAX_DOCUMENT_BYTES, requireVersion, type CmsD1Database, type CmsDocumentValidator } from './cms-store';

export interface CmsRoutesEnv extends CmsAccessEnv, CmsMediaEnv { CMS_DB?: CmsD1Database }
export interface CmsHandlerOptions {
  validateDocument: CmsDocumentValidator;
  access?: AccessVerifierOptions;
  /** Optional: media ids referenced from article markup inside visible posts (see media.ts). */
  articleMediaIds?: ArticleMediaIds;
}
export const MAX_CMS_REQUEST_BYTES = MAX_DOCUMENT_BYTES + 4096;

// ------------------------------------------------------------------------------------------------
// Public projection. EDIT THESE LISTS when your schema changes:
//  - DOCUMENT_FIELDS: top-level keys that may ever be public (anything else is dropped).
//  - PAGE_COLLECTIONS / PRODUCT_COLLECTIONS: arrays whose items ARE pages/products (dropped when hidden).
//  - ID_LIST_FIELDS: arrays of ids pointing at products (hidden ids removed).
// A record is hidden when enabled === false or published === false. Hiding propagates to a fixed point:
// hidden parent -> hidden child pages; hidden product <-> its product page; then every reference is removed.
// ------------------------------------------------------------------------------------------------
const DOCUMENT_FIELDS = ['schemaVersion', 'siteSettings', 'theme', 'navigation', 'footer', 'uiCopy', 'pages', 'products', 'faqs', 'media'] as const;
const PAGE_COLLECTIONS = ['pages'];
const PRODUCT_COLLECTIONS = ['products'];
const ID_LIST_FIELDS: Record<string, 'product'> = { productIds: 'product' };

type PublicRecord = Record<string, unknown>;
const records = (value: unknown): PublicRecord[] => Array.isArray(value) ? value : [];
const hidden = (value: PublicRecord) => value.enabled === false || value.published === false;
function pick(value: object, fields: readonly string[]) {
  const result: PublicRecord = {};
  for (const field of fields) if (Object.hasOwn(value, field)) result[field] = (value as PublicRecord)[field];
  return result;
}

export function publicCmsDocument(value: object): PublicRecord {
  const result = pick(value, DOCUMENT_FIELDS);
  const pages = records(result.pages);
  const products = records(result.products);
  const pageIds = new Set(pages.filter(hidden).map(r => r.id));
  const productIds = new Set(products.filter(hidden).map(r => r.id));
  let changed = true;
  while (changed) {
    const size = pageIds.size + productIds.size;
    for (const page of pages) if (pageIds.has(page.parentId) || productIds.has(page.productId)) pageIds.add(page.id);
    for (const page of pages) if (pageIds.has(page.id) && page.kind === 'product' && page.productId !== undefined) productIds.add(page.productId);
    changed = size !== pageIds.size + productIds.size;
  }
  function project(child: unknown, field = ''): unknown {
    if (Array.isArray(child)) {
      const ids = ID_LIST_FIELDS[field] === 'product' ? productIds : null;
      return child.filter(item => !ids?.has(item)).map(item => project(item, field)).filter(item => item !== undefined);
    }
    if (!child || typeof child !== 'object') return child;
    const record = child as PublicRecord;
    if (hidden(record) || pageIds.has(record.pageId) || productIds.has(record.productId) ||
      (PAGE_COLLECTIONS.includes(field) && pageIds.has(record.id)) || (PRODUCT_COLLECTIONS.includes(field) && productIds.has(record.id))) return undefined;
    return Object.fromEntries(Object.entries(record).map(([key, item]) => [key, project(item, key)]));
  }
  const projected = project(result) as PublicRecord;
  // Keep the media library, minus entries that ONLY hidden content used (their alt text could leak it).
  const media = records(result.media);
  function mediaReferences(child: unknown, ids = new Set<unknown>()): Set<unknown> {
    if (Array.isArray(child)) child.forEach(item => mediaReferences(item, ids));
    else if (child && typeof child === 'object') {
      for (const [key, item] of Object.entries(child)) {
        if (key === 'media') continue;
        if (key === 'mediaId') ids.add(item);
        mediaReferences(item, ids);
      }
    }
    return ids;
  }
  if (Array.isArray(result.media)) {
    const originalIds = mediaReferences(result);
    const publicIds = mediaReferences(projected);
    projected.media = media.filter(r => !originalIds.has(r.id) || publicIds.has(r.id));
  }
  return projected;
}

// Workers Free allows ~10 ms CPU per request. Validating + projecting a large document costs more, so visitors
// reuse one projection per isolate keyed by the immutable published revision number. Safe because every stored
// revision was validated on write and triggers forbid updates.
type PublicEntry = { version: number; document: PublicRecord; createdAt: string | null };
const publicCache = new WeakMap<CmsD1Database, PublicEntry>();
export async function readPublicDocument(db: CmsD1Database): Promise<PublicEntry | null> {
  const pointer = await db.prepare('SELECT published_revision FROM cms_documents WHERE id = 1').first<{ published_revision: number | null }>();
  const version = pointer?.published_revision;
  if (!version) return null;
  const cached = publicCache.get(db);
  if (cached && cached.version === version) return cached;
  const row = await db.prepare('SELECT document, created_at FROM cms_revisions WHERE version = ?').bind(version).first<{ document: string; created_at?: string }>();
  if (!row) return null;
  const parsed: unknown = JSON.parse(row.document);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray((parsed as PublicRecord).pages)) throw new CmsError(503, 'cms_unavailable');
  const entry = { version, document: publicCmsDocument(parsed), createdAt: row.created_at ?? null };
  publicCache.set(db, entry);
  return entry;
}

function json(value: unknown, status = 200, allow?: string) {
  return new Response(JSON.stringify(value), { status, headers: {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin',
    ...(allow ? { Allow: allow } : {}),
  } });
}

/** Byte-bounded JSON body: exact content type, no content-encoding, declared AND streamed length checked, fatal UTF-8. */
async function requestJson(request: Request, maxBytes: number): Promise<Record<string, unknown>> {
  const contentType = request.headers.get('content-type');
  if (!contentType || !/^application\/json(?:\s*;\s*charset=utf-8)?\s*$/i.test(contentType)) throw new CmsError(415, 'unsupported_media_type');
  if (request.headers.has('content-encoding')) throw new CmsError(415, 'unsupported_encoding');
  const declared = request.headers.get('content-length');
  if (declared && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    await request.body?.cancel();
    throw new CmsError(413, 'request_too_large');
  }
  if (!request.body) throw new CmsError(400, 'invalid_json');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) { await reader.cancel(); throw new CmsError(413, 'request_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value as Record<string, unknown>;
  } catch { throw new CmsError(400, 'invalid_json'); }
}
function exactFields(value: Record<string, unknown>, fields: readonly string[]) {
  if (Object.keys(value).length !== fields.length || fields.some(field => !Object.hasOwn(value, field))) throw new CmsError(400, 'invalid_request');
}
function queryNumber(value: string | null, fallback: number): number {
  if (value === null) return fallback;
  if (!/^[1-9]\d{0,15}$/.test(value) || !Number.isSafeInteger(Number(value))) throw new CmsError(400, 'invalid_pagination');
  return Number(value);
}
/** Decodes first: /%61dmin and /admin%2F.. must not slip past the guard. Undecodable = treat as admin (deny). */
export function isCmsAdminPath(path: string) {
  try { path = decodeURIComponent(path); } catch { return true; }
  return path === '/admin' || path.startsWith('/admin/') || path === '/api/admin' || path.startsWith('/api/admin/');
}

/**
 * Returns null for unrelated routes and for authenticated GET /admin* (the caller then serves the app shell).
 *   GET  /api/cms/document                      public {version, document} (projection)
 *   GET  /media/upload-<uuid>.<ext>             public only if the published document visibly uses it
 *   GET  /api/admin/content                     {version, draftRevision, publishedRevision, draft, published}
 *   PUT  /api/admin/content/draft               {expectedVersion, document}
 *   POST /api/admin/content/publish             {expectedVersion}
 *   POST /api/admin/content/rollback            {expectedVersion, revision}
 *   POST /api/admin/content/validate            {document}
 *   GET  /api/admin/content/revisions[?limit&before]   GET /api/admin/content/revisions/N
 *   POST /api/admin/media                       raw image body + X-CMS-Media-Metadata header
 *   GET  /api/admin/media/upload-...            private preview
 *   GET  /api/admin/recovery/backup | orphans   POST /api/admin/recovery/restore {backup, revision, expectedVersion}
 */
export function createCmsHandler(options: CmsHandlerOptions) {
  const verify = createAccessVerifier(options.access);
  return async (request: Request, env: CmsRoutesEnv): Promise<Response | null> => {
    const url = new URL(request.url);
    const path = url.pathname;
    const admin = isCmsAdminPath(path);
    const publicMedia = path.startsWith('/media/upload-');
    const publicRoute = path === '/api/cms/document';
    if (!admin && !publicRoute && !publicMedia) return null;
    const identity = admin ? await verify(request, env) : null;
    if (admin && !identity) return json({ error: 'unauthorized' }, 401);
    // Access JWTs are not readable cross-origin, but cookies are sent: reject cross-origin writes.
    if (admin && !['GET', 'HEAD'].includes(request.method) && request.headers.has('origin') && request.headers.get('origin') !== url.origin) {
      return json({ error: 'forbidden_origin' }, 403);
    }
    if (path === '/admin' || path.startsWith('/admin/')) {
      return ['GET', 'HEAD'].includes(request.method) ? null : json({ error: 'method_not_allowed' }, 405, 'GET, HEAD');
    }
    // Fetch Metadata blocks cross-site browser uploads even when Origin is omitted.
    if (path === '/api/admin/media' && request.method === 'POST' && request.headers.get('sec-fetch-site') === 'cross-site') return json({ error: 'forbidden_origin' }, 403);
    const mediaPrefix = publicMedia ? '/media/' : '/api/admin/media/';
    const mediaKey = path.startsWith(mediaPrefix) ? path.slice(mediaPrefix.length) : null;
    if (mediaKey !== null && !MEDIA_KEY_PATTERN.test(mediaKey)) return json({ error: 'not_found' }, 404);
    const revisionMatch = /^\/api\/admin\/content\/revisions\/([1-9]\d{0,15})$/.exec(path);
    const methods: Record<string, string> = {
      '/api/cms/document': 'GET', '/api/admin/content': 'GET',
      '/api/admin/content/draft': 'PUT', '/api/admin/content/publish': 'POST',
      '/api/admin/content/rollback': 'POST', '/api/admin/content/validate': 'POST',
      '/api/admin/content/revisions': 'GET', '/api/admin/media': 'POST',
      '/api/admin/recovery/backup': 'GET', '/api/admin/recovery/restore': 'POST', '/api/admin/recovery/orphans': 'GET',
    };
    const method = mediaKey !== null ? 'GET, HEAD' : revisionMatch ? 'GET' : methods[path];
    if (!method) return json({ error: 'not_found' }, 404);
    if (!method.split(', ').includes(request.method)) return json({ error: 'method_not_allowed' }, 405, method);
    if (!env.CMS_DB) return json({ error: 'cms_unavailable' }, 503);
    const store = new CmsStore(env.CMS_DB, options.validateDocument);
    try {
      // Charge the attempt BEFORE body reads, validation, history queries, backups or R2 work.
      if (identity) await consumeCmsRequest(env.CMS_DB, identity.subject,
        path.startsWith('/api/admin/recovery/') ? 'recovery' : ['GET', 'HEAD'].includes(request.method) ? 'read' : 'write');
      const actor = identity ? (identity.email ?? identity.subject) : '';
      if (path === '/api/admin/recovery/backup' || path === '/api/admin/recovery/orphans') await store.requireBoundedRecovery();
      if (path === '/api/admin/recovery/backup') return json(await exportBackup(env.CMS_DB, store, env.CMS_MEDIA));
      if (path === '/api/admin/recovery/orphans') return json(await orphanDryRun(env.CMS_DB, store, env.CMS_MEDIA));
      if (path === '/api/admin/recovery/restore') {
        const body = await requestJson(request, MAX_BACKUP_BYTES);
        exactFields(body, ['backup', 'revision', 'expectedVersion']);
        requireVersion(body.revision); requireVersion(body.expectedVersion);
        return json(await restoreBackup(store, env.CMS_MEDIA, body.backup, body.revision, body.expectedVersion, actor));
      }
      if (path === '/api/admin/media') return json(await uploadMedia(request, env, { db: env.CMS_DB, actor: identity!.subject }), 201);
      if (mediaKey !== null) {
        if (publicMedia) {
          const published = await readPublicDocument(env.CMS_DB);
          if (!published || !publishedMediaReferenced(published.document, `/media/${mediaKey}`, options.articleMediaIds)) throw new CmsError(404, 'not_found');
        }
        return await serveMedia(mediaKey, request, env);
      }
      if (publicRoute) {
        const published = await readPublicDocument(env.CMS_DB);
        return json({ version: published?.version ?? null, document: published ? published.document : null });
      }
      if (path === '/api/admin/content') return json(await store.read());
      if (revisionMatch) return json(await store.readRevision(Number(revisionMatch[1])));
      if (path === '/api/admin/content/revisions') {
        if ([...url.searchParams.keys()].some(key => key !== 'limit' && key !== 'before') || url.searchParams.getAll('limit').length > 1 || url.searchParams.getAll('before').length > 1) {
          throw new CmsError(400, 'invalid_pagination');
        }
        return json({ revisions: await store.revisions(queryNumber(url.searchParams.get('limit'), 50),
          queryNumber(url.searchParams.get('before'), Number.MAX_SAFE_INTEGER)) });
      }
      const body = await requestJson(request, path.endsWith('/publish') || path.endsWith('/rollback') ? 4096 : MAX_CMS_REQUEST_BYTES);
      if (path.endsWith('/validate')) {
        exactFields(body, ['document']);
        if (!withinByteLimit(JSON.stringify(store.validate(body.document)), MAX_DOCUMENT_BYTES)) throw new CmsError(413, 'document_too_large');
        return json({ valid: true });
      }
      exactFields(body, path.endsWith('/draft') ? ['expectedVersion', 'document'] : path.endsWith('/rollback') ? ['expectedVersion', 'revision'] : ['expectedVersion']);
      requireVersion(body.expectedVersion);
      if (path.endsWith('/draft')) return json(await store.saveDraft(body.document, body.expectedVersion, actor));
      if (path.endsWith('/publish')) return json(await store.publish(body.expectedVersion, actor));
      requireVersion(body.revision);
      return json(await store.rollback(body.revision, body.expectedVersion, actor));
    } catch (error) {
      // Never echo document values, identities, JWTs, database/provider errors or stack traces.
      const response = error instanceof CmsError ? json({ error: error.code }, error.status) : json({ error: 'cms_unavailable' }, 503);
      if (error instanceof CmsError && error.retryAfter) response.headers.set('Retry-After', String(error.retryAfter));
      return response;
    }
  };
}
