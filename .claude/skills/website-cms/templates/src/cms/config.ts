// Site configuration shared by the Worker, the public app and the editor. Edit this file first.
// Nothing here is secret: it ships in the browser bundle.

/** Content languages. The first one is the default and has no URL prefix (/about); others are prefixed (/fr/about). */
export const CMS_LOCALES = ['en', 'fr'] as const;
export type Locale = typeof CMS_LOCALES[number];
export const DEFAULT_LOCALE: Locale = CMS_LOCALES[0];

/** Full names for editor tabs and language switchers (never show raw codes to owners). */
export const LOCALE_NAMES: Record<Locale, string> = { en: 'English', fr: 'Français' };
/** og:locale values. */
export const OG_LOCALES: Record<Locale, string> = { en: 'en_US', fr: 'fr_FR' };
/** Right-to-left locales (e.g. 'ar', 'he'). */
export const RTL_LOCALES: readonly Locale[] = [];

/** Visible brand: appended to page titles unless already present. */
export const BRAND_NAME = 'Example Studio';
/** Used when CANONICAL_ORIGIN is not configured. https only, no path. */
export const DEFAULT_CANONICAL_ORIGIN = 'https://example.com';
/** schema.org type for the business (LocalBusiness, TravelAgency, Restaurant, Organization, ...). */
export const BUSINESS_SCHEMA_TYPE = 'LocalBusiness';

/** Paths the CMS may never give to a page. Include every locale code and every reserved top-level folder. */
export const RESERVED_SLUGS: readonly string[] = ['admin', 'api', 'assets', 'media', 'images', 'fonts', ...CMS_LOCALES];
