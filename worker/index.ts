import { validateCmsDocument } from '../src/cms/schema';
import { createCmsHandler, isCmsAdminPath, type CmsRoutesEnv } from './cms-routes';
import { publicSeoResponse } from './seo';
import { currentRates, ratesScript } from './exchange-rates';
import { canonicalOrigin } from '../src/cms/seo';

interface KVNamespaceReader {
  get(key: string): Promise<string | null>;
}

export interface Env extends CmsRoutesEnv {
  CANONICAL_ORIGIN?: string;
  CMS_SLUG_REDIRECTS?: string;
  /** Comma-separated hostnames that 301 to CANONICAL_ORIGIN (e.g. www). */
  CMS_REDIRECT_HOSTS?: string;
  CMS_PUBLIC_RATE_LIMIT_REQUIRED?: string;
  /** Comma-separated hostnames that serve only the editor (e.g. app.fezguidetours.com). */
  CMS_EDITOR_HOSTS?: string;
  CMS_PUBLIC_RATE_LIMITER?: { limit(options: { key: string }): Promise<{ success: boolean }> };
  CMS_KV?: KVNamespaceReader;
  ASSETS?: {
    fetch: (request: Request) => Promise<Response>;
  };
}

type JsonRecord = Record<string, unknown>;

const securityHeaders = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' https: blob:; font-src 'self'; connect-src 'self' https://cloudflareinsights.com; frame-src 'self' about:; frame-ancestors 'none'; base-uri 'self'; form-action 'none'; object-src 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

// Worker documents always come from JSON.parse and are size-checked where stored: use the cheap safety/size paths.
const cms = createCmsHandler({ validateDocument: value => validateCmsDocument(value, { parsedJson: true, sizeCheckedByCaller: true }) });

function jsonResponse(data: unknown, status = 200, cacheControl = 'no-store'): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      ...securityHeaders,
    },
  });
}

function publicCmsData(raw: string): JsonRecord {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid CMS data');
  }

  const { bookings: _privateBookings, ...publicData } = parsed as JsonRecord;
  return publicData;
}

/**
 * The app shell (the /admin editor, or any page while nothing is published) gets the day's exchange rates too, so
 * the editor's Pricing tool and live preview show the same MAD/USD amounts as the public pages. Returns undefined for
 * anything that is not a successful HTML GET. Shared with the local preview launcher (scripts/cms-preview.mjs).
 */
export async function shellWithRates(request: Request, response: Response, headers: Headers = new Headers(response.headers), ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response | undefined> {
  if (request.method !== 'GET' || !response.ok || !(response.headers.get('Content-Type') ?? '').includes('text/html')) return undefined;
  const html = (await response.text()).replace(/<\/body\s*>/i, `${ratesScript(await currentRates(ctx))}\n</body>`);
  for (const name of ['Content-Length', 'ETag', 'Last-Modified']) headers.delete(name);
  headers.set('Cache-Control', 'no-store');
  return new Response(html, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (env.CMS_REDIRECT_HOSTS) {
      const hosts = env.CMS_REDIRECT_HOSTS.split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
      if (hosts.includes(url.hostname.toLowerCase())) {
        const target = new URL(`${url.pathname}${url.search}`, canonicalOrigin(env.CANONICAL_ORIGIN));
        return new Response(null, { status: 301, headers: { Location: target.href, 'Cache-Control': 'public, max-age=3600' } });
      }
    }
    // Admin is always gated, including when D1 is absent, so writes and /admin
    // cannot fall through to assets. Public D1 routes replace KV only when CMS_DB exists.
    const admin = isCmsAdminPath(path);
    const staticAsset = /^\/(?:assets|images|fonts)(?:\/|$)/.test(path) || path === '/favicon.svg';
    // Editor-only hostnames: never serve a duplicate public site. Page routes open the editor;
    // admin, API, media and static files are handled exactly as on the main domain.
    const editorHosts = (env.CMS_EDITOR_HOSTS ?? '').split(',').map(host => host.trim().toLowerCase()).filter(Boolean);
    if (editorHosts.includes(url.hostname.toLowerCase())) {
      if (path === '/robots.txt') {
        return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders } });
      }
      const passthrough = admin || staticAsset || path.startsWith('/api/') || path.startsWith('/media/') || /\.[a-z0-9]+$/i.test(path);
      if (!passthrough) {
        return new Response(null, { status: 302, headers: { Location: '/admin', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', ...securityHeaders } });
      }
    }
    const dynamic = admin || path.startsWith('/api/') || path.startsWith('/media/upload-') || (Boolean(env.CMS_DB) && !staticAsset);
    if (env.CMS_PUBLIC_RATE_LIMIT_REQUIRED === 'true' && dynamic) {
      try {
        if (!env.CMS_PUBLIC_RATE_LIMITER) throw new Error();
        // Shared platform counter per Cloudflare location, not a global/billing cap. No IP/token key or logging.
        const admitted = await env.CMS_PUBLIC_RATE_LIMITER.limit({ key: 'cms-dynamic' });
        if (admitted.success !== true) {
          const response = jsonResponse({ error: 'cms_public_rate' }, 429);
          response.headers.set('Retry-After', '60');
          return response;
        }
      } catch {
        return jsonResponse({ error: 'cms_unavailable' }, 503);
      }
    }
    const publicCms = path === '/api/cms' || path === '/api/cms/document';
    if (admin || path.startsWith('/media/upload-') || (env.CMS_DB && publicCms)) {
      const cmsResponse = await cms(request, env);
      if (cmsResponse) return cmsResponse;
    }

    if (path === '/api/cms') {
      if (request.method !== 'GET') {
        const response = jsonResponse({ error: 'Method not allowed' }, 405);
        response.headers.set('Allow', 'GET');
        return response;
      }

      if (!env.CMS_KV) {
        return jsonResponse({ configured: false, message: 'CMS content is unavailable' }, 503);
      }

      try {
        const raw = await env.CMS_KV.get('fez_cms_data');
        if (!raw) {
          return jsonResponse({ configured: true, data: null }, 200, 'public, max-age=30, s-maxage=30');
        }

        return jsonResponse(publicCmsData(raw), 200, 'public, max-age=30, s-maxage=30');
      } catch {
        return jsonResponse({ error: 'CMS content is unavailable' }, 500);
      }
    }

    if (path.startsWith('/api/')) {
      return jsonResponse({ error: 'Not found' }, 404);
    }

    try {
      const seo = await publicSeoResponse(request, env, ctx);
      if (seo) {
        for (const [name, value] of Object.entries(securityHeaders)) seo.headers.set(name, value);
        seo.headers.set('Strict-Transport-Security', 'max-age=31536000');
        return seo;
      }
    } catch {
      // A configured store failure is not permission to reveal legacy source content.
      return new Response('Published content is unavailable', { status: 503, headers: { ...securityHeaders, 'Cache-Control': 'no-store' } });
    }

    if (env.ASSETS) {
      let assetResponse = await env.ASSETS.fetch(request);
      // A missing file (`/.env`, `/old-photo.jpg`, `/wp-login.php`) must not receive the SPA's
      // index.html with 200: that is a soft-404 for search engines and hides broken links.
      const fileLike = /\.[a-z0-9]+$/i.test(path) && !/\.html?$/i.test(path);
      const reserved = /^\/(?:assets|images|fonts|media|\.well-known)(?:\/|$)/.test(path);
      // not_found_handling is "none": page-style routes (the /admin editor, or every route while no
      // CMS revision is published) get the app shell here, never missing files or reserved folders.
      if (assetResponse.status === 404 && !fileLike && !reserved && ['GET', 'HEAD'].includes(request.method)) {
        await assetResponse.body?.cancel();
        assetResponse = await env.ASSETS.fetch(new Request(new URL('/index.html', url), { method: request.method, headers: { Accept: 'text/html' } }));
      }
      if ((fileLike || reserved) && assetResponse.ok && (assetResponse.headers.get('Content-Type') ?? '').includes('text/html')) {
        await assetResponse.body?.cancel();
        return new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store',
          'X-Robots-Tag': 'noindex', ...securityHeaders, 'Strict-Transport-Security': 'max-age=31536000' } });
      }
      const headers = new Headers(assetResponse.headers);
      for (const [name, value] of Object.entries(securityHeaders)) {
        headers.set(name, value);
      }
      headers.set('Strict-Transport-Security', 'max-age=31536000');

      const shell = await shellWithRates(request, assetResponse, headers, ctx);
      if (shell) return shell;

      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      });
    }

    return new Response('Not found', { status: 404, headers: securityHeaders });
  },
};
