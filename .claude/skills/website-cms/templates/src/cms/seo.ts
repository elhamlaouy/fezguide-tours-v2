// Per-route <head> built from the PUBLISHED (projected) document. Used by the Worker for every HTML response
// and by the client after in-app navigation, so both produce identical tags.
// Rules: every CMS string is escaped; URLs pass isSafeCmsUrl; JSON-LD mirrors only content visible on the page.
import { isSafeCmsUrl, type CmsDocument, type CmsPage } from './schema';
import { BRAND_NAME, BUSINESS_SCHEMA_TYPE, CMS_LOCALES, DEFAULT_CANONICAL_ORIGIN, OG_LOCALES, type Locale } from './config';
import { contentLanguage, localizedText, pageLocaleAvailable, publicProduct, resolveImage } from './render-utils';
import { pagePath, type PublicRoute } from './routing';

/** Trusted deployment config only (wrangler var). https, no path/query/credentials. Throws on misconfiguration. */
export function canonicalOrigin(configured?: string): string {
  if (!configured) return DEFAULT_CANONICAL_ORIGIN;
  const url = new URL(configured);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Invalid canonical origin');
  return url.origin;
}
export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** JSON safe inside <script>: no "</script>", no "<!--", no U+2028/2029 line terminators. */
export const safeJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
  .replace(/&/g, '\\u0026').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const BRAND_PATTERN = new RegExp(BRAND_NAME.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s?'), 'i');
export const brandedTitle = (title: string) => BRAND_PATTERN.test(title) ? title : `${title} | ${BRAND_NAME}`;
/** Replace with uiCopy lookups if owners should edit these. */
const NOT_FOUND: Partial<Record<Locale, string>> = { en: 'Page not found', fr: 'Page introuvable' };
const HOME_LABEL: Partial<Record<Locale, string>> = { en: 'Home', fr: 'Accueil' };
export const notFound = (language: Locale) => NOT_FOUND[language] ?? 'Page not found';

/** Authored description first; else the first substantial visible text, cut at a word under 160 chars. */
export function pageDescription(document: CmsDocument, page: CmsPage, language: Locale): string {
  const authored = localizedText(page.seo.description, language).trim();
  if (authored) return authored;
  const candidates = page.sections.filter(s => s.enabled).flatMap(s => {
    const copy = [localizedText(s.description, language)];
    if (s.type === 'richText') copy.push(...s.blocks.flatMap(b => b.type === 'list' ? b.items[language] : [localizedText(b.text, language)]));
    if (s.type === 'cardGrid') copy.push(...s.cards.map(card => localizedText(card.description, language)));
    return copy;
  }).filter(Boolean);
  const text = (candidates.find(c => c.trim().length >= 60) ?? candidates[0] ?? `${localizedText(page.title, language)} — ${document.siteSettings.siteName}`).replace(/\s+/g, ' ').trim();
  return text.length > 160 ? `${text.slice(0, 157).replace(/\s+\S*$/, '')}…` : text;
}

export function routeSeoHead(document: CmsDocument, route: PublicRoute, origin: string): string {
  const page = route.page;
  const language = page ? contentLanguage(page, route.language) : route.language;
  const plainTitle = page ? localizedText(page.seo.title, language) || localizedText(page.title, language) : `404 — ${notFound(language)}`;
  const title = page ? brandedTitle(plainTitle) : plainTitle;
  const description = page ? pageDescription(document, page, language) : notFound(language);
  const canonical = page ? `${origin}${pagePath(document, page.id, route.language)}` : undefined;
  const visibleImage = page?.sections.flatMap(s => !s.enabled ? [] : s.type === 'gallery' ? s.images : 'image' in s && s.image ? [s.image] : [])[0];
  const image = page?.seo.image ?? visibleImage;
  const imageSrc = image ? resolveImage(document, image, language)?.src : undefined;
  const imageUrl = imageSrc ? new URL(imageSrc, origin).href : undefined;
  const meta = (name: string, value: string, property = false) => `<meta ${property ? 'property' : 'name'}="${name}" content="${escapeHtml(value)}">`;
  const tags = [`<title>${escapeHtml(title)}</title>`, meta('description', description),
    meta('robots', !page || page.seo.noIndex ? 'noindex,follow' : 'index,follow'),
    meta('og:title', title, true), meta('og:description', description, true), meta('og:type', 'website', true),
    meta('og:site_name', document.siteSettings.siteName, true), meta('og:locale', OG_LOCALES[language], true),
    meta('twitter:card', imageUrl ? 'summary_large_image' : 'summary'), meta('twitter:title', title), meta('twitter:description', description)];
  if (imageUrl) tags.push(meta('og:image', imageUrl, true), meta('twitter:image', imageUrl));
  if (!canonical || !page) return tags.join('\n');

  tags.push(`<link rel="canonical" href="${escapeHtml(canonical)}">`, meta('og:url', canonical, true));
  const available = CMS_LOCALES.filter(locale => pageLocaleAvailable(document, page, locale));
  for (const lang of available) tags.push(`<link rel="alternate" hreflang="${lang}" href="${escapeHtml(`${origin}${pagePath(document, page.id, lang)}`)}">`);
  tags.push(`<link rel="alternate" hreflang="x-default" href="${escapeHtml(`${origin}${pagePath(document, page.id, available[0] ?? route.language)}`)}">`);

  const settings = document.siteSettings;
  const siteUrl = `${origin}/`;
  const sameAs = settings.socialUrls.filter(u => isSafeCmsUrl(u) && u.startsWith('https://'));
  const schema: Record<string, unknown>[] = [
    { '@context': 'https://schema.org', '@type': 'WebSite', name: BRAND_NAME, url: siteUrl },
    { '@context': 'https://schema.org', '@type': BUSINESS_SCHEMA_TYPE, name: BRAND_NAME, url: siteUrl,
      ...(settings.phoneNumber ? { telephone: settings.phoneNumber } : {}), ...(settings.email ? { email: settings.email } : {}),
      ...(localizedText(settings.address, language) ? { address: localizedText(settings.address, language) } : {}),
      logo: `${origin}/favicon.svg`, ...(sameAs.length ? { sameAs } : {}) },
    { '@context': 'https://schema.org', '@type': 'WebPage', name: plainTitle, description, url: canonical, inLanguage: language },
  ];
  if (page.id !== 'home') {
    // Bounded parent walk; hidden or untranslated parents are skipped.
    const chain = [page];
    let parent = page.parentId ? document.pages.find(p => p.id === page.parentId) : undefined;
    for (let steps = 0; parent && chain.length < 4 && steps < 8; steps++) {
      if (!chain.includes(parent) && parent.id !== 'home' && pageLocaleAvailable(document, parent, route.language)) chain.push(parent);
      const next = parent.parentId;
      parent = next ? document.pages.find(p => p.id === next) : undefined;
    }
    const crumbs = [{ name: HOME_LABEL[language] ?? 'Home', url: `${origin}${pagePath(document, 'home', route.language)}` },
      ...chain.reverse().map(item => ({ name: localizedText(item.title, language), url: `${origin}${pagePath(document, item.id, route.language)}` }))];
    schema.push({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.url })) });
  }
  // Offer markup only when the price is actually shown on this page (a booking CTA for this product).
  const product = page.kind === 'product' ? publicProduct(document, page.productId) : undefined;
  if (product && page.sections.some(s => s.enabled && s.type === 'cta' && s.variant === 'booking' && s.productId === product.id)) {
    schema.push({ '@context': 'https://schema.org', '@type': 'Product', name: localizedText(product.title, language), url: canonical,
      description: localizedText(product.shortDescription, language) || description, ...(imageUrl ? { image: imageUrl } : {}),
      ...(product.price ? { offers: { '@type': 'Offer', price: product.price.amount, priceCurrency: product.price.currency, url: canonical, availability: 'https://schema.org/InStock' } } : {}) });
  }
  // FAQPage mirrors exactly the questions visible faq sections render.
  const faqIds = [...new Set(page.sections.flatMap(s => s.enabled && s.type === 'faq' ? s.faqIds : []))];
  const questions = faqIds.flatMap(id => {
    const faq = document.faqs.find(item => item.id === id);
    const name = faq ? localizedText(faq.question, language).trim() : '';
    const answer = faq ? localizedText(faq.answer, language).trim() : '';
    return name && answer ? [{ '@type': 'Question', name, acceptedAnswer: { '@type': 'Answer', text: answer } }] : [];
  });
  if (questions.length) schema.push({ '@context': 'https://schema.org', '@type': 'FAQPage', url: canonical, inLanguage: language, mainEntity: questions });
  tags.push(`<script type="application/ld+json">${safeJson(schema)}</script>`);
  return tags.join('\n');
}

/** Client-side navigation: replace the same tags the Worker writes. Only escaped text/allowlisted attributes enter. */
export function applyRouteSeo(dom: Document, document: CmsDocument, route: PublicRoute): void {
  const origin = canonicalOrigin(dom.querySelector('meta[name="cms-canonical-origin"]')?.getAttribute('content') ?? undefined);
  const template = dom.createElement('template');
  template.innerHTML = routeSeoHead(document, route, origin);
  for (const node of dom.head.querySelectorAll('title, meta[name="description"], meta[name="robots"], meta[property^="og:"], meta[name^="twitter:"], link[rel="canonical"], link[rel="alternate"][hreflang], script[type="application/ld+json"]')) node.remove();
  dom.head.append(template.content);
}
