import type { CmsDocument, CmsSection } from '../src/cms/schema';
import { currentRates, ratesScript } from './exchange-rates';
import { withRate } from '../src/cms/exchange-rates';
import { isPublicPage, pageLocaleAvailable } from '../src/cms/render-utils';
import { pagePath, resolveRoute, type PublicRoute } from '../src/cms/routing';
import { resolveImage } from '../src/cms/render-utils';
import { imageSizes, optimizedImageSrc, responsiveImageProps } from '../src/cms/optimized-image';
import { readPublicDocument, type CmsRoutesEnv } from './cms-routes';
import { cachedSnapshot } from './ssr-snapshot';

export interface PublicSeoEnv extends CmsRoutesEnv {
  CANONICAL_ORIGIN?: string;
  /** Trusted deployment config: JSON object mapping old slugs to current stable page ids. */
  CMS_SLUG_REDIRECTS?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}
import { canonicalOrigin, routeSeoHead, safeJson, notFound } from '../src/cms/seo';
import { buildLlmsTxt } from '../src/cms/llms';

/** The Vite entrypoint is controlled markup, not arbitrary CMS HTML. Preserve all non-SEO assets. */
export function rewriteRouteHtml(html: string, document: CmsDocument, route: PublicRoute, origin: string, revision?: number): string {
  const attribute = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)?.slice(1).find(value => value !== undefined)?.toLowerCase();
  let result = html.replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, tag => attribute(tag, 'type') === 'application/ld+json' || attribute(tag, 'id') === 'cms-published-document' ? '' : tag)
    .replace(/<(?:meta|link)\b(?:"[^"]*"|'[^']*'|[^'">])*\/?\s*>/gi, tag => {
      const name = attribute(tag, 'name') ?? attribute(tag, 'property') ?? '';
      const rel = attribute(tag, 'rel');
      return name === 'description' || name === 'robots' || name.startsWith('og:') || name.startsWith('twitter:') || rel === 'canonical' || (rel === 'alternate' && attribute(tag, 'hreflang')) ? '' : tag;
    });
  // Replace stale source-route image hints, preserving font/script/style preloads.
  result = result.replace(/<link\b(?:"[^"]*"|'[^']*'|[^'">])*\/?\s*>/gi, tag => attribute(tag, 'rel') === 'preload' && attribute(tag, 'as') === 'image' ? '' : tag);
  const hero = route.page?.sections.find(section => section.type === 'hero' && section.enabled && section.variant !== 'minimal');
  const image = hero?.type === 'hero' && hero.image ? resolveImage(document, hero.image, route.language) : undefined;
  if (image) {
    // Only fixed manifest paths and numerically bounded CSS enter HTML attributes, never CMS URLs.
    const derivative = optimizedImageSrc(image.src);
    const props = responsiveImageProps(image.src, imageSizes(document.theme.containerWidth, hero?.variant === 'split' ? 'split' : 'banner'), true);
    if (/^\/images\/optimized\/[a-f0-9]+\.webp$/.test(derivative) && props.srcSet) result = result.replace(/<\/head\s*>/i, `<link rel="preload" as="image" href="${derivative}" imagesrcset="${props.srcSet}" imagesizes="${props.sizes}" fetchpriority="high">\n</head>`);
  }
  // Canonical pages/products drive published rendering. Keep stored/API legacy data intact,
  // but omit its duplicate collections from the validated public HTML bootstrap.
  // The restored authored cards still consume editorial highlights absent from the
  // section schema. Keep those public records; trim only duplicated product/archive collections.
  const productIds = new Set(document.products.map(product => product.id));
  const blogIds = new Set(document.blogPosts.map(post => post.id));
  const blogRoute = route.page?.id === 'blog' || blogIds.has(route.page?.id ?? '');
  const customIds = new Set(document.legacy.customPages.map(page => page.id));
  const pages = document.pages.map(page => {
    // Cross-page card summaries feed approvedPublicData. Custom pages retain their
    // authored projection; blog and post pages keep every post body (each post renders as its own page).
    if (page.id === route.page?.id || page.source === 'src/data/translations.ts' || customIds.has(page.id) ||
        blogRoute && (page.id === 'blog' || blogIds.has(page.id))) return page;
    const summary = page.kind === 'editorial' ? page.sections.find(section => section.enabled && section.type === 'richText' && section.blocks.some(block => block.type === 'paragraph')) : undefined;
    return { ...page, sections: page.sections.flatMap<CmsSection>(section => {
      if (section.type === 'cardGrid') return [section];
      // Preserve the canonical shortDescription fallback when no card/archive exists.
      if (section === summary && section.type === 'richText') return [{ ...section, blocks: section.blocks.filter(block => block.type === 'paragraph').slice(0, 1) }];
      return [];
    }) };
  });
  // Post bodies are read only by the blog list and post pages (every other route opens a post with a full page
  // load, which brings its own snapshot). Elsewhere they are a third of the HTML, so they ship empty there.
  const blogPosts = blogRoute ? document.blogPosts : document.blogPosts.map(post => ({ ...post, content: { en: '', fr: '', es: '' } }));
  const snapshot = { ...document, pages, blogPosts, legacy: { tours: document.legacy.tours.filter(tour => !productIds.has(tour.id)), customPages: document.legacy.customPages.filter(custom => document.pages.find(page => page.id === custom.id)?.source !== 'src/data/translations.ts'), blogPosts: [], teamMembers: [], faqs: [] } };
  // The scope is an explicit bootstrap envelope, never part of saved/API documents.
  const bootstrap = { scope: { version: 1, pageId: route.page?.id ?? null, language: route.language }, document: snapshot };
  result = result.replace(/<html\b[^>]*>/i, `<html lang="${route.language}" dir="ltr">`)
    .replace(/<\/head\s*>/i, `${routeSeoHead(document, route, origin)}\n<meta name="cms-canonical-origin" content="${origin}">\n</head>`)
    .replace(/<\/body\s*>/i, `<script id="cms-published-document" type="application/json">${safeJson(bootstrap)}</script>\n</body>`);
  // The visible page text, replaced by React on mount. Cached per (revision, page, language); built from public data only.
  const body = route.page ? cachedSnapshot(document, route.page, route.language, revision) : `<main><h1>404 — ${notFound(route.language)}</h1></main>`;
  return result.replace(/(<div\s+id=["']root["'][^>]*>)[\s\S]*?(<\/div>)/i, (_, open: string, close: string) => `${open}${body}${close}`);
}

const textResponse = (body: string, type: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' } });
export async function publicSeoResponse(request: Request, env: PublicSeoEnv, ctx?: { waitUntil(promise: Promise<unknown>): void }): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const discovery = path === '/sitemap.xml' || path === '/robots.txt' || path === '/llms.txt';
  if (!['GET', 'HEAD'].includes(request.method) || /^\/(?:admin|api|assets|images|media|\.well-known|cdn-cgi)(?:\/|$)/.test(path) || (!discovery && /\.[^/]+$/.test(path))) return null;
  const accept = request.headers.get('Accept') ?? '*/*';
  if (!discovery && !accept.includes('text/html') && !accept.includes('*/*')) return null;
  if (!env.CMS_DB) return null;
  // Cached per isolate by published revision; only the public projection enters HTML/SEO.
  const published = await readPublicDocument(env.CMS_DB);
  if (!published) return null;
  const document = published.document as unknown as CmsDocument;
  const origin = canonicalOrigin(env.CANONICAL_ORIGIN);
  if (path === '/robots.txt') return textResponse(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`, 'text/plain');
  if (path === '/llms.txt') return textResponse(request.method === 'HEAD' ? '' : buildLlmsTxt(document, origin), 'text/plain');
  if (path === '/sitemap.xml') {
    const parsedDate = published.createdAt ? new Date(published.createdAt) : undefined;
    const lastmod = parsedDate && !Number.isNaN(parsedDate.getTime()) ? `<lastmod>${parsedDate.toISOString()}</lastmod>` : '';
    const urls = document.pages.filter(page => isPublicPage(document, page) && !page.seo.noIndex).flatMap(page => (['en', 'fr', 'es'] as const).filter(language => pageLocaleAvailable(document, page, language)).map(language => {
      const alternates = (['en', 'fr', 'es'] as const).filter(lang => pageLocaleAvailable(document, page, lang)).map(lang => `<xhtml:link rel="alternate" hreflang="${lang}" href="${origin}${pagePath(document, page.id, lang)}"/>`).join('');
      return `<url><loc>${origin}${pagePath(document, page.id, language)}</loc>${lastmod}${alternates}</url>`;
    })).join('');
    return textResponse(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>`, 'application/xml');
  }
  const route = resolveRoute(url, document);
  if (!route.page && env.CMS_SLUG_REDIRECTS) {
    const raw = env.CMS_SLUG_REDIRECTS;
    if (raw.length > 16_000) throw new Error('Oversized slug redirects');
    const aliases: unknown = JSON.parse(raw);
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases) || Object.keys(aliases).length > 100 ||
      Object.entries(aliases).some(([from, to]) => !/^[a-z0-9][a-z0-9-]{0,79}$/.test(from) || typeof to !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(to))) throw new Error('Invalid slug redirects');
    const key = route.experienceId ?? route.pageId;
    const targetId = Object.hasOwn(aliases, key) ? (aliases as Record<string, string>)[key] : undefined;
    const target = document.pages.find(page => page.id === targetId && isPublicPage(document, page));
    if (target) {
      const search = new URLSearchParams(url.search);
      for (const name of ['page', 'experience', 'tour', 'lang', 'language']) search.delete(name);
      route.redirect = `${pagePath(document, target.id, route.language)}${search.size ? `?${search}` : ''}`;
    }
  }
  if (route.redirect) return new Response(null, { status: 308, headers: { Location: route.redirect, 'Cache-Control': 'no-store' } });
  if (!env.ASSETS) return textResponse('Public assets are unavailable', 'text/plain', 503);
  const assetUrl = new URL('/index.html', url);
  const asset = await env.ASSETS.fetch(new Request(assetUrl, { headers: { Accept: 'text/html' } }));
  if (!asset.ok || !asset.headers.get('Content-Type')?.includes('text/html')) return textResponse('Public assets are unavailable', 'text/plain', 503);
  // Today's exchange rates for the tour price equivalents, added per request (the route HTML itself is cached per revision).
  const rates = await currentRates(ctx);
  // "{rate}" in owner text becomes the day's EUR->MAD rate in the server HTML (snapshot and embedded data alike).
  const html = withRate(rewriteRouteHtml(await asset.text(), document, route, origin, published.version), rates)
    .replace(/<\/body\s*>/i, `${ratesScript(rates)}\n</body>`);
  return new Response(request.method === 'HEAD' ? null : html, { status: route.page ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
