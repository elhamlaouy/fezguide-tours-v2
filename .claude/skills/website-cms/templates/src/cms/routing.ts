// URL <-> page. The URL is the source of truth (reload, back/forward, crawlers), never history.state.
// The default locale has no prefix (/about); others are prefixed (/fr/about). Home is the locale root.
import { CMS_LOCALES, DEFAULT_LOCALE, type Locale } from './config';
import type { CmsDocument, CmsPage } from './schema';
import { pageLocaleAvailable } from './render-utils';

export interface PublicRoute { language: Locale; pageId: string; page?: CmsPage; redirect?: string }

const isLocale = (value: string | undefined | null): value is Locale => CMS_LOCALES.includes(value as Locale);

/** A validated relative canonical is the preferred route; the stored slug stays an alias that 308s to it. */
export function preferredSlug(page: CmsPage): string {
  return page.seo.canonical?.startsWith('/') ? page.seo.canonical.slice(1) : page.slug;
}

export function pagePath(document: CmsDocument | null, key: string, language: Locale): string {
  const page = document?.pages.find(p => p.id === key) ?? document?.pages.find(p => p.slug === key);
  const prefix = language === DEFAULT_LOCALE ? '' : `/${language}`;
  const tail = (page?.id ?? key) === 'home' ? '' : `/${encodeURIComponent(page ? preferredSlug(page) : key)}`;
  return `${prefix}${tail}` || '/';
}

/** Resolve a URL to a public page. Unknown or unavailable pages yield no `page` (the caller answers 404).
 * Any non-canonical spelling of a known page (id alias, old slug, /en prefix, ?lang=) yields `redirect` (308). */
export function resolveRoute(url: URL, document: CmsDocument | null = null): PublicRoute {
  const segments = url.pathname.split('/').filter(Boolean);
  const prefixed = isLocale(segments[0]);
  const queryLanguage = url.searchParams.get('lang');
  const language: Locale = prefixed ? segments[0] as Locale : isLocale(queryLanguage) ? queryLanguage : DEFAULT_LOCALE;
  let key: string;
  try { key = decodeURIComponent(segments.slice(prefixed ? 1 : 0).join('/')) || 'home'; } catch { key = '\u0000'; }
  const candidate = document?.pages.find(p => preferredSlug(p) === key) ?? document?.pages.find(p => p.slug === key) ?? document?.pages.find(p => p.id === key);
  const page = candidate && document && pageLocaleAvailable(document, candidate, language) ? candidate : undefined;
  const route: PublicRoute = { language, pageId: page?.id ?? key, page };
  if (page) {
    const target = pagePath(document, page.id, language);
    if (url.pathname !== target || queryLanguage !== null) {
      const search = new URLSearchParams(url.search);
      search.delete('lang');
      route.redirect = `${target}${search.size ? `?${search}` : ''}${url.hash}`;
    }
  }
  return route;
}
