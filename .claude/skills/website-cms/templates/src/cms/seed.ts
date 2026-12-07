// createCmsSeed(): today's site expressed as a CMS document. Used ONLY to bootstrap an empty database
// (editor "Load the current website content" button -> saved as a private draft) and in tests.
// Never write the seed over a live database: production changes go through the editor or a guarded patch (references/11).
// Replace this starter with the real inventory (references/15). Record provenance in `source` fields.
import { CMS_LOCALES, BRAND_NAME, type Locale } from './config';
import type { CmsDocument, Localized } from './schema';

/** Same text in every locale; replace with real translations. Empty string = not translated yet. */
const all = (text: string): Localized => Object.fromEntries(CMS_LOCALES.map(locale => [locale, text])) as Record<Locale, string>;

export function createCmsSeed(): CmsDocument {
  return {
    schemaVersion: 1,
    siteSettings: { siteName: BRAND_NAME, address: all(''), socialUrls: [] },
    theme: {
      colors: { primary: '#1f2937', accent: '#2563eb', background: '#ffffff', text: '#111827' },
      font: 'system', fontScale: 1, containerWidth: 1280, spacing: 'comfortable', radius: 'rounded',
      buttonVariant: 'solid', cardVariant: 'outlined',
    },
    navigation: [
      { id: 'nav-home', label: all('Home'), enabled: true, pageId: 'home' },
      { id: 'nav-services', label: all('Services'), enabled: true, pageId: 'services' },
    ],
    footer: { text: all(`© ${BRAND_NAME}`), links: [] },
    uiCopy: { 'button.book': all('Book now') },
    pages: [
      {
        id: 'home', slug: 'home', kind: 'landing', enabled: true, title: all('Home'),
        seo: { title: all(BRAND_NAME), description: all('') },
        sections: [
          { id: 'home-hero', type: 'hero', variant: 'banner', enabled: true, title: all('Welcome'), description: all('What we do, in one sentence.'),
            image: { mediaId: 'hero', alt: all('') }, links: [{ id: 'hero-cta', label: all('See services'), enabled: true, pageId: 'services' }] },
          { id: 'home-products', type: 'productGrid', variant: 'featured', enabled: true, title: all('Popular'), productIds: ['consultation'] },
          { id: 'home-faq', type: 'faq', variant: 'accordion', enabled: true, title: all('Questions'), faqIds: ['faq-hours'] },
        ],
        source: 'src/pages/Home.tsx',
      },
      {
        id: 'services', slug: 'services', kind: 'landing', enabled: true, title: all('Services'),
        seo: { title: all('Services'), description: all('') },
        sections: [{ id: 'services-grid', type: 'productGrid', variant: 'overview', enabled: true, title: all('Services'), productIds: ['consultation'] }],
      },
      {
        id: 'consultation', slug: 'consultation', kind: 'product', productId: 'consultation', parentId: 'services', enabled: true, title: all('Consultation'),
        seo: { title: all('Consultation'), description: all('') },
        sections: [
          { id: 'consultation-intro', type: 'richText', variant: 'story', enabled: true, title: all('Consultation'), blocks: [{ type: 'paragraph', text: all('Describe the service here.') }] },
          { id: 'consultation-book', type: 'cta', variant: 'booking', enabled: true, productId: 'consultation', links: [{ id: 'book-mail', label: all('Email us'), enabled: true, href: 'mailto:hello@example.com' }] },
        ],
      },
    ],
    products: [{ id: 'consultation', title: all('Consultation'), shortDescription: all('One hour with an expert.'), published: true, price: { amount: 90, currency: 'EUR', basis: 'person' } }],
    faqs: [{ id: 'faq-hours', question: all('When are you open?'), answer: all('Monday to Friday, 9:00–18:00.') }],
    media: [{ id: 'hero', src: '/images/hero.jpg', alt: all('Hero photo'), width: 1600, height: 900 }],
  };
}
