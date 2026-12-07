// Worker entry. Order: host redirects -> editor-only host -> public rate limit -> CMS API/admin -> SEO HTML -> assets.
// wrangler.toml MUST set assets.not_found_handling = "none" and run_worker_first for page routes (references/05).
import { validateCmsDocument } from '../src/cms/schema';
import { canonicalOrigin } from '../src/cms/seo';
import { createCmsHandler, isCmsAdminPath } from './cms-routes';
import { publicSeoResponse, type PublicSeoEnv } from './seo';

export interface Env extends PublicSeoEnv {
  /** Comma-separated hostnames that 301 to CANONICAL_ORIGIN (e.g. www.example.com). */
  CMS_REDIRECT_HOSTS?: string;
  /** Comma-separated hostnames that serve ONLY the editor (e.g. app.example.com). */
  CMS_EDITOR_HOSTS?: string;
  /** "true" = deny dynamic routes if the rate-limit binding is missing (fail closed in production). */
  CMS_PUBLIC_RATE_LIMIT_REQUIRED?: string;
  CMS_PUBLIC_RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
}

// Cloudflare Web Analytics needs exactly these two hosts. Never add 'unsafe-inline' to script-src.
const securityHeaders: Record<string, string> = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' https: blob:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; frame-src 'self' about:; frame-ancestors 'none'; base-uri 'self'; form-action 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Strict-Transport-Security': 'max-age=31536000',
};
const withSecurity = (response: Response) => {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(securityHeaders)) out.headers.set(name, value);
  return out;
};
const hostList = (value?: string) => (value ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
const plain = (body: string, status: number, extra: Record<string, string> = {}) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders, ...extra } });

// Worker documents always come from JSON.parse and are size-checked where stored: use the cheap paths.
const cms = createCmsHandler({ validateDocument: value => validateCmsDocument(value, { parsedJson: true, sizeCheckedByCaller: true }) });

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const host = url.hostname.toLowerCase();

    if (hostList(env.CMS_REDIRECT_HOSTS).includes(host)) {
      const target = new URL(`${url.pathname}${url.search}`, canonicalOrigin(env.CANONICAL_ORIGIN));
      return new Response(null, { status: 301, headers: { Location: target.href, 'Cache-Control': 'public, max-age=3600' } });
    }
    const admin = isCmsAdminPath(path);
    const staticAsset = /^\/(?:assets|images|fonts)(?:\/|$)/.test(path) || path === '/favicon.svg';
    // Editor-only host: no duplicate public site. Page routes go to /admin; everything else behaves as on the main domain.
    if (hostList(env.CMS_EDITOR_HOSTS).includes(host)) {
      if (path === '/robots.txt') return plain('User-agent: *\nDisallow: /\n', 200);
      const passthrough = admin || staticAsset || path.startsWith('/api/') || path.startsWith('/media/') || /\.[a-z0-9]+$/i.test(path);
      if (!passthrough) return new Response(null, { status: 302, headers: { Location: '/admin', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', ...securityHeaders } });
    }

    const dynamic = admin || path.startsWith('/api/') || path.startsWith('/media/upload-') || (Boolean(env.CMS_DB) && !staticAsset);
    if (env.CMS_PUBLIC_RATE_LIMIT_REQUIRED === 'true' && dynamic) {
      try {
        if (!env.CMS_PUBLIC_RATE_LIMITER) throw new Error();
        // Per-location platform counter, not a billing cap. No IP key, no logging of visitors.
        const admitted = await env.CMS_PUBLIC_RATE_LIMITER.limit({ key: 'cms-dynamic' });
        if (admitted.success !== true) return withSecurity(new Response(JSON.stringify({ error: 'cms_public_rate' }), { status: 429, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Retry-After': '60' } }));
      } catch {
        return withSecurity(new Response(JSON.stringify({ error: 'cms_unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } }));
      }
    }

    // Admin is ALWAYS routed through the handler (even without D1) so /admin and writes never fall through to assets.
    if (admin || path.startsWith('/media/') || path.startsWith('/api/')) {
      const response = await cms(request, env);
      if (response) return withSecurity(response);
      if (!admin) return withSecurity(new Response(JSON.stringify({ error: 'not_found' }), { status: 404, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } }));
    }

    if (!admin) {
      try {
        const seo = await publicSeoResponse(request, env);
        if (seo) return withSecurity(seo);
      } catch {
        // A store failure is not permission to show stale or seed content.
        return plain('Published content is unavailable', 503);
      }
    }

    if (!env.ASSETS) return plain('Not found', 404);
    let asset = await env.ASSETS.fetch(request);
    // Missing files (/.env, /wp-login.php, old chunks) must be REAL 404s, never index.html with 200.
    const fileLike = /\.[a-z0-9]+$/i.test(path) && !/\.html?$/i.test(path);
    const reserved = /^\/(?:assets|images|fonts|media|\.well-known)(?:\/|$)/.test(path);
    // Page-style routes (/admin, or any route while nothing is published) get the app shell.
    if (asset.status === 404 && !fileLike && !reserved && ['GET', 'HEAD'].includes(request.method)) {
      await asset.body?.cancel();
      asset = await env.ASSETS.fetch(new Request(new URL('/index.html', url), { method: request.method, headers: { Accept: 'text/html' } }));
    }
    if ((fileLike || reserved) && (asset.status === 404 || (asset.ok && (asset.headers.get('Content-Type') ?? '').includes('text/html')))) {
      await asset.body?.cancel();
      return plain('Not found', 404, { 'X-Robots-Tag': 'noindex' });
    }
    return withSecurity(asset);
  },
};
