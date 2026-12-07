// Server-side SEO: robots.txt, sitemap.xml, llms.txt and per-route HTML (head + text snapshot + embedded document).
// Everything is generated from the PUBLISHED projection (readPublicDocument), never from drafts or the seed.
import type { CmsDocument, CmsPage, CmsSection } from '../src/cms/schema';
import { isSafeCmsUrl } from '../src/cms/schema';
import { CMS_LOCALES, RTL_LOCALES, type Locale } from '../src/cms/config';
import { contentLanguage, formatPrice, isPublicPage, localizedText, pageLocaleAvailable, publicProduct, visibleLink } from '../src/cms/render-utils';
import { pagePath, resolveRoute, type PublicRoute } from '../src/cms/routing';
import { canonicalOrigin, escapeHtml as esc, notFound, pageDescription, routeSeoHead, safeJson } from '../src/cms/seo';
import { readPublicDocument, type CmsRoutesEnv } from './cms-routes';

export interface PublicSeoEnv extends CmsRoutesEnv {
  CANONICAL_ORIGIN?: string;
  /** Trusted deployment config: JSON object { "old-slug": "page-id" } for renamed pages (max 100). */
  CMS_SLUG_REDIRECTS?: string;
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

// ------------------------------------------------------------------------------------------------
// Text snapshot inside #root: what crawlers and no-JS visitors read. React replaces it on mount, so it
// must be text the visitor also sees after hydration (no cloaking). Escaped text only, safe URLs only.
// ------------------------------------------------------------------------------------------------
const tag = (name: string, value: string) => value ? `<${name}>${esc(value)}</${name}>` : '';
function sectionHtml(document: CmsDocument, section: CmsSection, language: Locale, first: boolean): string {
  const heading = tag(first ? 'h1' : 'h2', localizedText(section.title, language));
  const lead = tag('p', localizedText(section.description, language));
  const links = 'links' in section ? section.links.filter(link => visibleLink(document, link)).map(link => {
    const label = localizedText(link.label, language);
    const href = link.pageId !== undefined ? pagePath(document, link.pageId, language) : link.href!;
    return label && (link.pageId !== undefined || isSafeCmsUrl(href)) ? `<li><a href="${esc(href)}">${esc(label)}</a></li>` : '';
  }).join('') : '';
  let body = '';
  if (section.type === 'richText') body = section.blocks.map(block =>
    block.type === 'list' ? `<ul>${block.items[language].map(item => tag('li', item)).join('')}</ul>`
      : block.type === 'heading' ? tag('h3', localizedText(block.text, language))
        : block.type === 'link' ? (isSafeCmsUrl(block.href) ? `<p><a href="${esc(block.href)}">${esc(localizedText(block.text, language))}</a></p>` : '')
          : tag('p', localizedText(block.text, language))).join('');
  if (section.type === 'cardGrid') body = `<ul>${section.cards.map(card => `<li>${tag('h3', localizedText(card.title, language))}${tag('p', localizedText(card.description, language))}</li>`).join('')}</ul>`;
  if (section.type === 'productGrid') body = `<ul>${section.productIds.flatMap(id => {
    const product = publicProduct(document, id);
    const target = product && document.pages.find(p => p.kind === 'product' && p.productId === id);
    return product && target && pageLocaleAvailable(document, target, language)
      ? [`<li><h3><a href="${esc(pagePath(document, target.id, language))}">${esc(localizedText(product.title, language))}</a></h3>${tag('p', localizedText(product.shortDescription, language))}${tag('p', formatPrice(product, language))}</li>`] : [];
  }).join('')}</ul>`;
  if (section.type === 'faq') body = section.faqIds.map(id => document.faqs.find(f => f.id === id)).map(faq => faq ? tag('h3', localizedText(faq.question, language)) + tag('p', localizedText(faq.answer, language)) : '').join('');
  return `<section>${heading}${lead}${body}${links ? `<ul>${links}</ul>` : ''}</section>`;
}
const snapshotCache = new Map<string, string>();
export function pageSnapshot(document: CmsDocument, page: CmsPage, language: Locale, revision?: number): string {
  const key = `${revision}:${page.id}:${language}`;
  const hit = revision !== undefined ? snapshotCache.get(key) : undefined;
  if (hit) return hit;
  const lang = contentLanguage(page, language);
  const nav = document.navigation.filter(link => visibleLink(document, link) && link.pageId !== undefined)
    .map(link => `<li><a href="${esc(pagePath(document, link.pageId!, language))}">${esc(localizedText(link.label, lang))}</a></li>`).join('');
  const sections = page.sections.filter(s => s.enabled);
  const hasH1 = sections[0] && localizedText(sections[0].title, lang);
  const html = `<header><nav><ul>${nav}</ul></nav></header><main>${hasH1 ? '' : tag('h1', localizedText(page.title, lang))}${sections.map((s, i) => sectionHtml(document, s, lang, i === 0 && Boolean(hasH1))).join('')}</main><footer>${tag('p', localizedText(document.footer.text, lang))}</footer>`;
  if (revision !== undefined) { if (snapshotCache.size > 500) snapshotCache.clear(); snapshotCache.set(key, html); }
  return html;
}

/** The Vite index.html is controlled markup. Strip its SEO tags, add the route's, embed the document, fill #root. */
export function rewriteRouteHtml(html: string, document: CmsDocument, route: PublicRoute, origin: string, revision?: number): string {
  const attribute = (t: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(t)?.slice(1).find(v => v !== undefined)?.toLowerCase();
  let result = html.replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, t => attribute(t, 'type') === 'application/ld+json' || attribute(t, 'id') === 'cms-published-document' ? '' : t)
    .replace(/<(?:meta|link)\b(?:"[^"]*"|'[^']*'|[^'">])*\/?\s*>/gi, t => {
      const name = attribute(t, 'name') ?? attribute(t, 'property') ?? '';
      const rel = attribute(t, 'rel');
      return name === 'description' || name === 'robots' || name.startsWith('og:') || name.startsWith('twitter:') || rel === 'canonical' || (rel === 'alternate' && attribute(t, 'hreflang')) ? '' : t;
    });
  // The client reads this before first paint (references/07). Scope tells it which route it was built for.
  // Large sites: trim other pages' sections here to keep the HTML small (keep what cards/menus need).
  const bootstrap = { scope: { version: 1, pageId: route.page?.id ?? null, language: route.language }, document };
  const dir = RTL_LOCALES.includes(route.language) ? 'rtl' : 'ltr';
  result = result.replace(/<html\b[^>]*>/i, `<html lang="${route.language}" dir="${dir}">`)
    .replace(/<\/head\s*>/i, `${routeSeoHead(document, route, origin)}\n<meta name="cms-canonical-origin" content="${esc(origin)}">\n</head>`)
    .replace(/<\/body\s*>/i, `<script id="cms-published-document" type="application/json">${safeJson(bootstrap)}</script>\n</body>`);
  const body = route.page ? pageSnapshot(document, route.page, route.language, revision) : `<main><h1>404 — ${esc(notFound(route.language))}</h1></main>`;
  return result.replace(/(<div\s+id=["']root["'][^>]*>)[\s\S]*?(<\/div>)/i, (_, open: string, close: string) => `${open}${body}${close}`);
}

/** Plain-text site map for AI crawlers (https://llmstxt.org): public pages only, default-locale titles + descriptions. */
export function buildLlmsTxt(document: CmsDocument, origin: string): string {
  const language = CMS_LOCALES[0];
  const lines = [`# ${document.siteSettings.siteName}`, ''];
  for (const page of document.pages.filter(p => pageLocaleAvailable(document, p, language) && !p.seo.noIndex)) {
    const title = localizedText(page.title, contentLanguage(page, language)).replace(/[\r\n[\]]+/g, ' ');
    lines.push(`- [${title}](${origin}${pagePath(document, page.id, language)}): ${pageDescription(document, page, contentLanguage(page, language)).replace(/[\r\n]+/g, ' ')}`);
  }
  return `${lines.join('\n')}\n`;
}

const text = (body: string, type: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' } });

/** null = not an SEO route, or nothing published yet: the caller serves the static app shell. Throws on store failure. */
export async function publicSeoResponse(request: Request, env: PublicSeoEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const discovery = path === '/sitemap.xml' || path === '/robots.txt' || path === '/llms.txt';
  if (!['GET', 'HEAD'].includes(request.method) || /^\/(?:admin|api|assets|images|fonts|media|\.well-known|cdn-cgi)(?:\/|$)/.test(path) || (!discovery && /\.[^/]+$/.test(path))) return null;
  const accept = request.headers.get('Accept') ?? '*/*';
  if (!discovery && !accept.includes('text/html') && !accept.includes('*/*')) return null;
  if (!env.CMS_DB) return null;
  const published = await readPublicDocument(env.CMS_DB);
  if (!published) return null;
  const document = published.document as unknown as CmsDocument;
  const origin = canonicalOrigin(env.CANONICAL_ORIGIN);
  if (path === '/robots.txt') return text(`User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nSitemap: ${origin}/sitemap.xml\n`, 'text/plain');
  if (path === '/llms.txt') return text(request.method === 'HEAD' ? '' : buildLlmsTxt(document, origin), 'text/plain');
  if (path === '/sitemap.xml') {
    const date = published.createdAt ? new Date(published.createdAt) : undefined;
    const lastmod = date && !Number.isNaN(date.getTime()) ? `<lastmod>${date.toISOString()}</lastmod>` : '';
    const urls = document.pages.filter(page => isPublicPage(document, page) && !page.seo.noIndex).flatMap(page => {
      const locales = CMS_LOCALES.filter(lang => pageLocaleAvailable(document, page, lang));
      const alternates = locales.map(lang => `<xhtml:link rel="alternate" hreflang="${lang}" href="${esc(`${origin}${pagePath(document, page.id, lang)}`)}"/>`).join('');
      return locales.map(lang => `<url><loc>${esc(`${origin}${pagePath(document, page.id, lang)}`)}</loc>${lastmod}${alternates}</url>`);
    }).join('');
    return text(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>`, 'application/xml');
  }
  const route = resolveRoute(url, document);
  if (!route.page && env.CMS_SLUG_REDIRECTS) {
    if (env.CMS_SLUG_REDIRECTS.length > 16_000) throw new Error('Oversized slug redirects');
    const aliases: unknown = JSON.parse(env.CMS_SLUG_REDIRECTS);
    if (!aliases || typeof aliases !== 'object' || Array.isArray(aliases) || Object.keys(aliases).length > 100 ||
      Object.entries(aliases).some(([from, to]) => !/^[a-z0-9][a-z0-9-]{0,79}$/.test(from) || typeof to !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(to))) throw new Error('Invalid slug redirects');
    const targetId = Object.hasOwn(aliases, route.pageId) ? (aliases as Record<string, string>)[route.pageId] : undefined;
    const target = document.pages.find(p => p.id === targetId && isPublicPage(document, p));
    if (target) route.redirect = `${pagePath(document, target.id, route.language)}${url.search}`;
  }
  if (route.redirect) return new Response(null, { status: 308, headers: { Location: route.redirect, 'Cache-Control': 'no-store' } });
  if (!env.ASSETS) return text('Public assets are unavailable', 'text/plain', 503);
  const asset = await env.ASSETS.fetch(new Request(new URL('/index.html', url), { headers: { Accept: 'text/html' } }));
  if (!asset.ok || !asset.headers.get('Content-Type')?.includes('text/html')) return text('Public assets are unavailable', 'text/plain', 503);
  const html = rewriteRouteHtml(await asset.text(), document, route, origin, published.version);
  // Unknown routes are REAL 404s (noindex head), never the home page with 200.
  return new Response(request.method === 'HEAD' ? null : html, { status: route.page ? 200 : 404, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
}
