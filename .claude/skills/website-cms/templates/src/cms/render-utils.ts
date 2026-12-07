// Pure helpers shared by the React renderer, the Worker's SEO/snapshot code and the editor preview.
// No React import here so the Worker can use it. Every visibility rule lives in ONE place (isPublicPage etc.):
// the public projection, the sitemap, the renderer and the snapshot must all agree.
import { isSafeCmsUrl, type CmsDocument, type CmsImage, type CmsLink, type CmsPage, type CmsProduct, type CmsTheme, type Localized } from './schema';
import type { Locale } from './config';

/** Empty string = "not translated". Never silently show another language here: fallback is explicit per page. */
export function localizedText(value: Partial<Localized> | undefined, language: Locale): string {
  return value?.[language] ?? '';
}
export function localizedList(value: Partial<Localized<string[]>> | undefined, language: Locale): string[] {
  return value?.[language] ?? [];
}
/** Follows the page's validated localeFallback chain (e.g. fr -> en) with a cycle guard. */
export function contentLanguage(page: CmsPage, language: Locale): Locale {
  const seen = new Set<Locale>();
  let resolved = language;
  while (page.localeFallback?.[resolved] && !seen.has(resolved)) {
    seen.add(resolved);
    resolved = page.localeFallback[resolved]!;
  }
  return resolved;
}
export function isPublicPage(document: CmsDocument, page: CmsPage): boolean {
  if (!page.enabled) return false;
  if (page.kind === 'product') {
    const product = document.products.find(p => p.id === page.productId);
    if (!product || !product.published) return false;
  }
  // Hidden parent hides the subtree (bounded walk; the validator already rejects cycles).
  let parent = page.parentId ? document.pages.find(p => p.id === page.parentId) : undefined;
  for (let steps = 0; parent && steps < 16; steps++) {
    if (!parent.enabled) return false;
    parent = parent.parentId ? document.pages.find(p => p.id === parent!.parentId) : undefined;
  }
  return true;
}
/** A page exists in a language when it is public and has a title in its content language. */
export function pageLocaleAvailable(document: CmsDocument, page: CmsPage, language: Locale): boolean {
  return isPublicPage(document, page) && Boolean(localizedText(page.title, contentLanguage(page, language)).trim());
}
export function publicPage(document: CmsDocument, pageId: string | undefined): CmsPage | undefined {
  return document.pages.find(p => p.id === pageId && isPublicPage(document, p));
}
export function publicProduct(document: CmsDocument, productId: string | undefined): CmsProduct | undefined {
  return document.products.find(p => p.id === productId && p.published &&
    document.pages.some(page => page.kind === 'product' && page.productId === p.id && isPublicPage(document, page)));
}
export function visibleLink(document: CmsDocument, link: CmsLink): boolean {
  return link.enabled && (link.pageId !== undefined ? Boolean(publicPage(document, link.pageId)) : isSafeCmsUrl(link.href));
}
export interface ResolvedImage { src: string; alt: string; caption: string; width?: number; height?: number; objectPosition?: string }
export function resolveImage(document: CmsDocument, image: CmsImage, language: Locale): ResolvedImage | undefined {
  const media = document.media.find(m => m.id === image.mediaId);
  // Editor-only copies may show authenticated upload previews; the validator rejects these URLs in saved content.
  if (!media || (!isSafeCmsUrl(media.src, true) && !/^\/api\/admin\/media\/upload-[a-f0-9-]{36}\.(jpg|png|webp)$/.test(media.src))) return undefined;
  return {
    src: media.src, alt: localizedText(image.alt, language) || localizedText(media.alt, language),
    caption: image.caption === undefined ? localizedText(media.caption, language) : localizedText(image.caption, language),
    width: media.width, height: media.height,
    objectPosition: media.focalPoint ? `${media.focalPoint.x * 100}% ${media.focalPoint.y * 100}%` : undefined,
  };
}
/** Interface text: owner-editable registry with a code fallback (references/02, uiCopy). */
export function uiText(document: CmsDocument, key: string, language: Locale, fallback: Localized): string {
  return localizedText(document.uiCopy[key], language) || localizedText(fallback, language);
}
export function formatPrice(product: CmsProduct, language: Locale): string {
  const price = product.price;
  if (!price || !Number.isFinite(price.amount)) return '';
  try {
    return new Intl.NumberFormat(language, { style: 'currency', currency: price.currency, maximumFractionDigits: price.amount % 1 ? 2 : 0 }).format(price.amount);
  } catch { return ''; }
}

const FONTS: Record<CmsTheme['font'], string> = {
  system: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  inter: 'Inter, system-ui, sans-serif',
};
const SPACING = { compact: '2rem', comfortable: '4rem', generous: '6rem' } as const;
const RADII = { square: '0px', rounded: '1rem', pill: '2rem' } as const;
export type CmsThemeStyle = Record<`--cms-${string}`, string | number>;
/** Explicit token allowlist: CMS values map onto fixed CSS variables, never class names or free CSS.
 * Use as a React style object on the app root (cast to CSSProperties) or serialize for SSR. */
export function themeStyle(theme: CmsTheme): CmsThemeStyle {
  const color = (value: string, fallback: string) => /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
  const bounded = (value: number, min: number, max: number, fallback: number) => Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  return {
    '--cms-primary': color(theme.colors.primary, '#1f2937'), '--cms-accent': color(theme.colors.accent, '#2563eb'),
    '--cms-background': color(theme.colors.background, '#ffffff'), '--cms-text': color(theme.colors.text, '#111827'),
    '--cms-font': FONTS[theme.font] ?? FONTS.system, '--cms-font-scale': bounded(theme.fontScale, 0.8, 1.4, 1),
    '--cms-container': `${bounded(theme.containerWidth, 960, 1600, 1280)}px`,
    '--cms-section-gap': SPACING[theme.spacing] ?? SPACING.comfortable, '--cms-radius': RADII[theme.radius] ?? RADII.rounded,
    '--cms-button-bg': theme.buttonVariant === 'outline' ? 'transparent' : 'var(--cms-accent)',
    '--cms-button-text': theme.buttonVariant === 'outline' ? 'var(--cms-primary)' : '#ffffff',
    '--cms-card-border': theme.cardVariant === 'flat' ? 'transparent' : '#e5e7eb',
  };
}
