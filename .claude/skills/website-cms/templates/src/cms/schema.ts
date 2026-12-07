// CMS document model: types + validator. Shared by the Worker (every write) and the editor (before saving).
//
// Rules (keep them): pure check, returns errors, never throws, never mutates, NEVER defaults/merges/rewrites
// an editor's value. Unknown fields are errors. URLs pass isSafeCmsUrl. Content is data, never HTML/CSS/JS.
//
// This is a STARTER: keep the Checker machinery, isSafeCmsUrl, withinByteLimit and the reference pass;
// replace the section union and collections with what your site's inventory needs (references/15).
import { CMS_LOCALES, RESERVED_SLUGS, type Locale } from './config';

export type Localized<T = string> = Record<Locale, T>;
export const CMS_LIMITS = { bytes: 2_000_000, pages: 150, sections: 100, products: 100, media: 1000, items: 100, text: 20_000, title: 500, uiCopy: 2000, errors: 100 } as const;

// ---------------------------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------------------------
export interface CmsLink { id: string; label: Localized; enabled: boolean; pageId?: string; href?: string }
export interface CmsImage { mediaId: string; alt: Localized; caption?: Localized }
export interface CmsTheme {
  colors: { primary: string; accent: string; background: string; text: string };
  font: 'system' | 'inter'; fontScale: number; containerWidth: number;
  spacing: 'compact' | 'comfortable' | 'generous'; radius: 'square' | 'rounded' | 'pill';
  buttonVariant: 'solid' | 'outline'; cardVariant: 'outlined' | 'flat';
}
export type CmsRichTextBlock =
  | { type: 'paragraph' | 'heading' | 'quote'; text: Localized }
  | { type: 'list'; items: Localized<string[]> }
  | { type: 'link'; text: Localized; href: string };
export interface CmsCard { id: string; title: Localized; description: Localized; image?: CmsImage; pageId?: string; badge?: Localized }
interface SectionBase { id: string; enabled: boolean; title?: Localized; eyebrow?: Localized; description?: Localized }
export type CmsSection = SectionBase & (
  | { type: 'hero'; variant: 'banner' | 'split' | 'minimal'; image?: CmsImage; links: CmsLink[] }
  | { type: 'richText'; variant: 'story' | 'panel'; blocks: CmsRichTextBlock[] }
  | { type: 'cardGrid'; variant: 'overview' | 'featured'; cards: CmsCard[] }
  | { type: 'productGrid'; variant: 'overview' | 'featured'; productIds: string[] }
  | { type: 'gallery'; variant: 'grid' | 'carousel'; images: CmsImage[] }
  | { type: 'cta'; variant: 'banner' | 'split' | 'booking'; productId?: string; image?: CmsImage; links: CmsLink[] }
  | { type: 'faq'; variant: 'accordion' | 'list'; faqIds: string[] }
  | { type: 'contact'; variant: 'banner' | 'panel'; links: CmsLink[] }
);
export type CmsSectionType = CmsSection['type'];
export interface CmsPage {
  id: string; slug: string; kind: 'editorial' | 'product' | 'landing'; enabled: boolean; title: Localized;
  parentId?: string; productId?: string; localeFallback?: Partial<Record<Locale, Locale>>;
  seo: { title: Localized; description: Localized; canonical?: string; image?: CmsImage; noIndex?: boolean };
  sections: CmsSection[]; source?: string;
}
export interface CmsProduct {
  id: string; title: Localized; shortDescription: Localized; image?: CmsImage; published: boolean;
  price?: { amount: number; currency: 'EUR' | 'USD' | 'GBP'; basis: 'person' | 'group' | 'item' };
}
export interface CmsFaq { id: string; question: Localized; answer: Localized }
export interface CmsMedia {
  id: string; src: string; alt: Localized; caption?: Localized; width?: number; height?: number;
  focalPoint?: { x: number; y: number }; source?: string;
}
export interface CmsSiteSettings { siteName: string; phoneNumber?: string; email?: string; address: Localized; socialUrls: string[] }
export interface CmsDocument {
  schemaVersion: 1; siteSettings: CmsSiteSettings; theme: CmsTheme; navigation: CmsLink[];
  footer: { text: Localized; links: CmsLink[] }; uiCopy: Record<string, Localized>;
  pages: CmsPage[]; products: CmsProduct[]; faqs: CmsFaq[]; media: CmsMedia[];
}
export type CmsValidationResult = { valid: true; errors: string[]; document: CmsDocument } | { valid: false; errors: string[] };

// ---------------------------------------------------------------------------------------------------------------
// URL gate: the ONE function every renderer, snapshot and validator uses.
// ---------------------------------------------------------------------------------------------------------------
/** Links are data, never scripts. Relative URLs must remain same-origin root/fragment links. */
export function isSafeCmsUrl(value: unknown, image = false): value is string {
  if (typeof value !== 'string' || !value || value.length > 2048 || value !== value.trim() || /[\\\u0000- \u007f]/.test(value)) return false;
  let decoded: string;
  try { decoded = decodeURIComponent(value); } catch { return false; }
  if (/[\\\u0000-\u001f\u007f]/.test(decoded) || /(^|\/)\.\.?($|[/?#])/.test(decoded) || /%[0-9a-f]{2}/i.test(decoded)) return false;
  if (image && /\.svg(?:[?#]|$)/i.test(decoded)) return false;
  if (decoded.startsWith('/') && !decoded.startsWith('//')) return !image || /^\/images\/[^?#]+\.(?:jpe?g|png|webp|avif|gif)$/i.test(decoded) || /^\/media\/[a-z0-9/-]+\.(?:jpe?g|png|webp|avif|gif)$/i.test(decoded);
  if (!image && /^#[a-z0-9-]+$/i.test(decoded)) return true;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:') return Boolean(url.hostname) && !url.username && !url.password;
    if (!image && url.protocol === 'mailto:') return /^[^\s@?]+@[^\s@?]+\.[^\s@?]+$/.test(url.pathname) && !url.search && !url.hash;
    if (!image && url.protocol === 'tel:') return /^\+?[0-9-]{7,20}$/.test(url.pathname);
  } catch { return false; }
  return false;
}

/** UTF-8 byte length never exceeds 3 × UTF-16 code units, so the encode pass is only needed near the limit. */
export function withinByteLimit(text: string, limit: number): boolean {
  if (text.length > limit) return false;
  return text.length * 3 <= limit || new TextEncoder().encode(text).length <= limit;
}

// ---------------------------------------------------------------------------------------------------------------
// JSON safety (before any traversal)
// ---------------------------------------------------------------------------------------------------------------
/** Full check for values from anywhere (editor state, imports): no getters, symbols, holes, prototypes, cycles. */
function isPlainJson(value: unknown, seen = new Set<object>(), depth = 0): boolean {
  if (depth > 30) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key))) return false;
  if (Array.isArray(value) && (value.length > CMS_LIMITS.media || Object.keys(value).length !== value.length)) return false;
  seen.add(value);
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
    if ((!descriptor.enumerable && !(Array.isArray(value) && key === 'length')) || descriptor.get || descriptor.set || !isPlainJson(descriptor.value, seen, depth + 1)) return false;
  }
  seen.delete(value);
  return true;
}
/** Cheap check for values produced by JSON.parse (Worker bodies, stored revisions): depth, sizes, pollution keys. */
function isParsedJsonSafe(value: unknown, depth = 0): boolean {
  if (depth > 30) return false;
  if (value === null || typeof value !== 'object') return typeof value !== 'number' || Number.isFinite(value);
  if (Array.isArray(value)) {
    if (value.length > CMS_LIMITS.media) return false;
    for (let i = 0; i < value.length; i++) if (!isParsedJsonSafe(value[i], depth + 1)) return false;
    return true;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) return false;
  for (const key in value) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return false;
    if (!isParsedJsonSafe((value as Record<string, unknown>)[key], depth + 1)) return false;
  }
  // JSON.parse creates "__proto__" as an own data property that for…in does not reveal on every engine.
  return !Object.prototype.hasOwnProperty.call(value, '__proto__');
}

// ---------------------------------------------------------------------------------------------------------------
// Shape checker (combinators). Errors are "path: message", capped.
// ---------------------------------------------------------------------------------------------------------------
type FieldCheck = (value: unknown, path: string) => void;
type FieldSpec = Record<string, FieldCheck>;

class Checker {
  errors: string[] = [];
  fail(path: string, message: string): void { if (this.errors.length < CMS_LIMITS.errors) this.errors.push(`${path}: ${message}`); }
  text(max: number = CMS_LIMITS.text, pattern?: RegExp): FieldCheck {
    return (v, p) => { if (typeof v !== 'string' || v.length > max || (pattern && !pattern.test(v))) this.fail(p, 'invalid or oversized string'); };
  }
  id: FieldCheck = this.text(80, /^[a-z0-9][a-z0-9-]*$/);
  bool: FieldCheck = (v, p) => { if (typeof v !== 'boolean') this.fail(p, 'expected boolean'); };
  num(min: number, max: number, integer = false): FieldCheck {
    return (v, p) => { if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max || (integer && !Number.isInteger(v))) this.fail(p, 'number out of range'); };
  }
  oneOf(...values: (string | number)[]): FieldCheck {
    return (v, p) => { if (!values.includes(v as string)) this.fail(p, 'unsupported value'); };
  }
  opt(check: FieldCheck): FieldCheck { return (v, p) => { if (v !== undefined) check(v, p); }; }
  record(spec: FieldSpec): FieldCheck {
    return (v, p) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) { this.fail(p, 'expected object'); return; }
      const item = v as Record<string, unknown>;
      for (const key of Object.keys(item)) if (!Object.hasOwn(spec, key)) this.fail(`${p}.${key}`, 'unknown field');
      for (const [key, check] of Object.entries(spec)) check(item[key], `${p}.${key}`);
    };
  }
  array(check: FieldCheck, max: number = CMS_LIMITS.items): FieldCheck {
    return (v, p) => {
      if (!Array.isArray(v) || v.length > max) { this.fail(p, 'expected bounded array'); return; }
      v.forEach((item, i) => check(item, `${p}[${i}]`));
    };
  }
  /** Every configured locale must be present (empty string = not translated). */
  localized(check: FieldCheck = this.text()): FieldCheck {
    return this.record(Object.fromEntries(CMS_LOCALES.map(locale => [locale, check])));
  }
  dict(check: FieldCheck, max: number): FieldCheck {
    return (v, p) => {
      if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).length > max) { this.fail(p, 'expected bounded dictionary'); return; }
      for (const [key, child] of Object.entries(v)) {
        if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/.test(key)) this.fail(p, 'invalid dictionary key');
        check(child, `${p}.${key}`);
      }
    };
  }
  url(image = false): FieldCheck { return (v, p) => { if (!isSafeCmsUrl(v, image)) this.fail(p, 'unsafe URL'); }; }
  hex: FieldCheck = this.text(7, /^#[0-9a-f]{6}$/i);

  copy = this.localized();
  title = this.localized(this.text(CMS_LIMITS.title));
  list = this.localized(this.array(this.text()));
  image = this.record({ mediaId: this.id, alt: this.copy, caption: this.opt(this.copy) });
  link: FieldCheck = (v, p) => {
    this.record({ id: this.id, label: this.title, enabled: this.bool, pageId: this.opt(this.id), href: this.opt(this.url()) })(v, p);
    if (v && typeof v === 'object') {
      const l = v as CmsLink;
      if ((l.pageId !== undefined) === (l.href !== undefined)) this.fail(p, 'exactly one link target required');
    }
  };
  block: FieldCheck = (v, p) => {
    const t = (v as CmsRichTextBlock | null)?.type;
    if (t === 'paragraph' || t === 'heading' || t === 'quote') this.record({ type: this.oneOf(t), text: this.copy })(v, p);
    else if (t === 'list') this.record({ type: this.oneOf(t), items: this.list })(v, p);
    else if (t === 'link') this.record({ type: this.oneOf(t), text: this.copy, href: this.url() })(v, p);
    else this.fail(p, 'unsupported rich text block');
  };
  section: FieldCheck = (v, p) => {
    const t = (v as CmsSection | null)?.type;
    // Approved variants only: a new layout is new code, not new data.
    const extra: Record<CmsSectionType, FieldSpec> = {
      hero: { variant: this.oneOf('banner', 'split', 'minimal'), image: this.opt(this.image), links: this.array(this.link) },
      richText: { variant: this.oneOf('story', 'panel'), blocks: this.array(this.block) },
      cardGrid: { variant: this.oneOf('overview', 'featured'), cards: this.array(this.record({ id: this.id, title: this.title, description: this.copy, image: this.opt(this.image), pageId: this.opt(this.id), badge: this.opt(this.title) })) },
      productGrid: { variant: this.oneOf('overview', 'featured'), productIds: this.array(this.id) },
      gallery: { variant: this.oneOf('grid', 'carousel'), images: this.array(this.image) },
      cta: { variant: this.oneOf('banner', 'split', 'booking'), productId: this.opt(this.id), image: this.opt(this.image), links: this.array(this.link) },
      faq: { variant: this.oneOf('accordion', 'list'), faqIds: this.array(this.id) },
      contact: { variant: this.oneOf('banner', 'panel'), links: this.array(this.link) },
    };
    if (!t || !Object.hasOwn(extra, t)) { this.fail(p, 'unsupported section type'); return; }
    this.record({ id: this.id, type: this.oneOf(t), enabled: this.bool, title: this.opt(this.title), eyebrow: this.opt(this.title), description: this.opt(this.copy), ...extra[t] })(v, p);
  };
  page = this.record({
    id: this.id, slug: this.id, kind: this.oneOf('editorial', 'product', 'landing'), enabled: this.bool, title: this.title,
    parentId: this.opt(this.id), productId: this.opt(this.id),
    localeFallback: this.opt(this.record(Object.fromEntries(CMS_LOCALES.map(locale => [locale, this.opt(this.oneOf(...CMS_LOCALES))])))),
    seo: this.record({ title: this.title, description: this.copy, canonical: this.opt(this.url()), image: this.opt(this.image), noIndex: this.opt(this.bool) }),
    sections: this.array(this.section, CMS_LIMITS.sections), source: this.opt(this.text(500)),
  });
  document = this.record({
    schemaVersion: this.oneOf(1),
    siteSettings: this.record({
      siteName: this.text(200), phoneNumber: this.opt(this.text(30, /^\+?[0-9 ()-]{7,30}$/)), email: this.opt(this.text(254, /^[^\s@]+@[^\s@]+\.[^\s@]+$/)),
      address: this.copy, socialUrls: this.array(this.url(), 20),
    }),
    theme: this.record({
      colors: this.record({ primary: this.hex, accent: this.hex, background: this.hex, text: this.hex }),
      font: this.oneOf('system', 'inter'), fontScale: this.num(0.8, 1.4), containerWidth: this.num(960, 1600, true),
      spacing: this.oneOf('compact', 'comfortable', 'generous'), radius: this.oneOf('square', 'rounded', 'pill'),
      buttonVariant: this.oneOf('solid', 'outline'), cardVariant: this.oneOf('outlined', 'flat'),
    }),
    navigation: this.array(this.link), footer: this.record({ text: this.copy, links: this.array(this.link) }),
    uiCopy: this.dict(this.copy, CMS_LIMITS.uiCopy),
    pages: this.array(this.page, CMS_LIMITS.pages),
    products: this.array(this.record({
      id: this.id, title: this.title, shortDescription: this.copy, image: this.opt(this.image), published: this.bool,
      price: this.opt(this.record({ amount: this.num(0, 1_000_000), currency: this.oneOf('EUR', 'USD', 'GBP'), basis: this.oneOf('person', 'group', 'item') })),
    }), CMS_LIMITS.products),
    faqs: this.array(this.record({ id: this.id, question: this.copy, answer: this.copy })),
    media: this.array(this.record({
      id: this.id, src: this.url(true), alt: this.copy, caption: this.opt(this.copy),
      width: this.opt(this.num(1, 20000, true)), height: this.opt(this.num(1, 20000, true)),
      focalPoint: this.opt(this.record({ x: this.num(0, 1), y: this.num(0, 1) })), source: this.opt(this.text(500)),
    }), CMS_LIMITS.media),
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Reference pass: only on shape-valid documents.
// ---------------------------------------------------------------------------------------------------------------
function checkReferences(c: Checker, d: CmsDocument): void {
  const fail = (path: string, message: string) => c.fail(path, message);
  const unique = (values: string[], path: string) => { if (new Set(values).size !== values.length) fail(path, 'duplicate identifier'); };
  const ids = (items: { id: string }[], path: string) => { unique(items.map(i => i.id), path); return new Set(items.map(i => i.id)); };
  if (!d.pages.length) fail('pages', 'at least one page required');
  if (!d.pages.some(page => page.id === 'home')) fail('pages', 'a page with id "home" is required');
  const pagesById = new Map(d.pages.map(p => [p.id, p]));
  const pageIds = ids(d.pages, 'pages');
  unique(d.pages.map(p => p.slug), 'pages.slug');
  const productIds = ids(d.products, 'products');
  const mediaIds = ids(d.media, 'media');
  const faqIds = ids(d.faqs, 'faqs');
  const ref = (id: string | undefined, set: Set<string>, path: string) => { if (id !== undefined && !set.has(id)) fail(path, 'missing reference'); };
  const checkImage = (img: CmsImage | undefined, path: string) => ref(img?.mediaId, mediaIds, path);
  const links = (items: CmsLink[], path: string) => { ids(items, path); items.forEach(l => ref(l.pageId, pageIds, path)); };
  links(d.navigation, 'navigation'); links(d.footer.links, 'footer.links');
  for (const media of d.media) if ((media.width === undefined) !== (media.height === undefined)) fail(`media.${media.id}`, 'width and height must be provided together');
  for (const product of d.products) {
    checkImage(product.image, `products.${product.id}.image`);
    const detail = d.pages.find(page => page.kind === 'product' && page.productId === product.id);
    if (!detail) fail(`products.${product.id}`, 'product requires its product detail page');
  }
  for (const page of d.pages) {
    const p = `pages.${page.id}`;
    if (RESERVED_SLUGS.includes(page.slug)) fail(p, 'reserved slug');
    if (page.seo.canonical?.startsWith('/')) {
      const preferred = page.seo.canonical.slice(1);
      if ((page.id === 'home' ? preferred !== '' : !/^[a-z0-9][a-z0-9-]{0,79}$/.test(preferred)) || RESERVED_SLUGS.includes(preferred)) fail(`${p}.seo.canonical`, 'invalid canonical route');
      if (d.pages.some(other => other.id !== page.id && (other.slug === preferred || other.id === preferred || other.seo.canonical === page.seo.canonical))) fail(`${p}.seo.canonical`, 'canonical route already used');
    }
    ref(page.parentId, pageIds, `${p}.parentId`); ref(page.productId, productIds, `${p}.productId`);
    const ancestors = new Set([page.id]);
    let parentId = page.parentId;
    while (parentId !== undefined) {
      if (ancestors.has(parentId)) { fail(p, 'cyclic page parents'); break; }
      ancestors.add(parentId); parentId = pagesById.get(parentId)?.parentId;
    }
    if (page.kind === 'product' && !page.productId) fail(p, 'product page requires productId');
    if (page.kind !== 'product' && page.productId) fail(p, 'non-product page cannot be bookable');
    for (const locale of CMS_LOCALES) {
      const visited = new Set<Locale>([locale]);
      let fallback = page.localeFallback?.[locale];
      while (fallback !== undefined) {
        if (visited.has(fallback)) { fail(`${p}.localeFallback`, 'cyclic locale fallback'); break; }
        visited.add(fallback); fallback = page.localeFallback?.[fallback];
      }
    }
    ids(page.sections, `${p}.sections`); checkImage(page.seo.image, `${p}.seo.image`);
    for (const s of page.sections) {
      const path = `${p}.sections.${s.id}`;
      if ('image' in s) checkImage(s.image, path);
      if ('links' in s) links(s.links, path);
      if (s.type === 'cta') {
        ref(s.productId, productIds, path);
        if (s.variant === 'booking' && (page.kind !== 'product' || s.productId !== page.productId)) fail(path, 'booking CTA must target this product page');
      }
      if (s.type === 'productGrid') { unique(s.productIds, path); s.productIds.forEach(i => ref(i, productIds, path)); }
      if (s.type === 'gallery') s.images.forEach(i => checkImage(i, path));
      if (s.type === 'cardGrid') { ids(s.cards, path); s.cards.forEach(card => { checkImage(card.image, path); ref(card.pageId, pageIds, path); }); }
      if (s.type === 'faq') { unique(s.faqIds, path); s.faqIds.forEach(i => ref(i, faqIds, path)); }
    }
  }
}

export interface ValidateOptions {
  /** The value came straight from JSON.parse (Worker request bodies, stored revisions): use the cheap safety check. */
  parsedJson?: boolean;
  /** The caller enforces the byte limit itself on the serialized form it stores: skip the size pass here. */
  sizeCheckedByCaller?: boolean;
}

/** Pure validation: never merges source defaults into an editor's valid document. */
export function validateCmsDocument(value: unknown, options: ValidateOptions = {}): CmsValidationResult {
  const c = new Checker();
  try {
    if (!(options.parsedJson ? isParsedJsonSafe(value) : isPlainJson(value))) return { valid: false, errors: ['document: expected safe JSON data'] };
    if (!options.sizeCheckedByCaller && !withinByteLimit(JSON.stringify(value), CMS_LIMITS.bytes)) return { valid: false, errors: ['document: exceeds byte limit'] };
    c.document(value, 'document');
    if (c.errors.length) return { valid: false, errors: c.errors };
    const d = value as CmsDocument;
    checkReferences(c, d);
    return c.errors.length ? { valid: false, errors: c.errors } : { valid: true, errors: [], document: d };
  } catch { return { valid: false, errors: ['document: invalid input'] }; }
}
