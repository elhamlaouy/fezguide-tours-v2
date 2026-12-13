// The Partners & Listings page and its footer link, defined once. The seed (fresh databases) and the live-document
// patch (src/cms/live-patches.ts) both call these builders, so the two can never drift apart.
// After it is live, the owner edits it like any other page in /admin (cards, text, links, photo, order).
import type { CmsCard, CmsImage, CmsLink, CmsPage, Localized } from './schema';
import { MERIDIAN_DISPATCH_URL } from './public-document';

export const PARTNERS_PAGE_ID = 'partners';
export const PARTNERS_FOOTER_LINK_ID = 'footer-partners';
/** Library photo for the hero (Bab Boujloud gate). A document that lacks it simply gets a hero without a photo. */
export const PARTNERS_HERO_IMAGE_SRC = '/images/fez-medina/medina-08.jpg';

const copy = (en: string, fr: string, es: string): Localized => ({ en, fr, es });
const TITLE = copy('Partners & Listings', 'Partenaires et annuaires', 'Socios y perfiles');
const httpsOnly = (value: string | undefined) => value && value.startsWith('https://') ? value : undefined;

/** Outside profiles the cards link to. Tripadvisor and Google Maps come from the document's own contact settings. */
export interface PartnerLinks { tripadvisor?: string; googleMaps?: string }

export function buildPartnerCards(links: PartnerLinks): CmsCard[] {
  const cards: CmsCard[] = [{
    id: 'meridian-dispatch', href: MERIDIAN_DISPATCH_URL,
    badge: copy('Travel directory', 'Annuaire de voyage', 'Directorio de viajes'),
    title: copy('Meridian Dispatch', 'Meridian Dispatch', 'Meridian Dispatch'),
    description: copy(
      'An independent travel directory of local experiences around the world. Find our Fez profile there, alongside other trusted local hosts.',
      'Un annuaire de voyage indépendant qui présente des expériences locales dans le monde entier. Notre profil de Fès y figure, aux côtés d’autres hôtes locaux de confiance.',
      'Un directorio de viajes independiente con experiencias locales de todo el mundo. Allí encontrarás nuestro perfil de Fez, junto a otros anfitriones locales de confianza.',
    ),
  }];
  const tripadvisor = httpsOnly(links.tripadvisor);
  if (tripadvisor) cards.push({
    id: 'tripadvisor', href: tripadvisor,
    badge: copy('Traveller reviews', 'Avis de voyageurs', 'Opiniones de viajeros'),
    title: copy('Tripadvisor', 'Tripadvisor', 'Tripadvisor'),
    description: copy(
      'Read honest reviews from travellers who explored Fez with our guides, and share your own story after your tour.',
      'Lisez les avis sincères de voyageurs qui ont découvert Fès avec nos guides, et partagez votre propre expérience après votre visite.',
      'Lee las opiniones sinceras de viajeros que descubrieron Fez con nuestros guías y comparte tu propia experiencia después de tu visita.',
    ),
  });
  const googleMaps = httpsOnly(links.googleMaps);
  if (googleMaps) cards.push({
    id: 'google-maps', href: googleMaps,
    badge: copy('Find us', 'Nous trouver', 'Encuéntranos'),
    title: copy('Google Maps', 'Google Maps', 'Google Maps'),
    description: copy(
      'See where we are in Fez, get directions and read what visitors say about us on Google.',
      'Voyez où nous sommes à Fès, obtenez l’itinéraire et lisez ce que les visiteurs disent de nous sur Google.',
      'Mira dónde estamos en Fez, consigue indicaciones y lee lo que dicen de nosotros los visitantes en Google.',
    ),
  });
  return cards;
}

export function buildPartnersPage({ links, image, whatsappHref }: { links: PartnerLinks; image?: CmsImage; whatsappHref: string }): CmsPage {
  return {
    id: PARTNERS_PAGE_ID, slug: PARTNERS_PAGE_ID, title: TITLE, kind: 'landing', enabled: true,
    seo: {
      // Titles stay within the editor's 42-character Google counter; descriptions within 155.
      title: copy('Our Partners & Listings in Fez', 'Nos partenaires et annuaires à Fès', 'Nuestros socios y perfiles en Fez'),
      description: copy(
        'Find Fez Guide Tours on trusted travel directories and review sites: Meridian Dispatch, Tripadvisor and Google Maps.',
        'Retrouvez Fez Guide Tours sur des annuaires de voyage et sites d’avis de confiance : Meridian Dispatch, Tripadvisor et Google Maps.',
        'Encuentra Fez Guide Tours en directorios de viaje y webs de opiniones de confianza: Meridian Dispatch, Tripadvisor y Google Maps.',
      ),
    },
    sections: [
      {
        id: 'hero', type: 'hero', variant: 'banner', enabled: true, title: TITLE,
        eyebrow: copy('Where to Find Us', 'Où nous trouver', 'Dónde encontrarnos'),
        description: copy(
          'The trusted travel directories and review sites where you can find our local team in Fez.',
          'Les annuaires de voyage et sites d’avis de confiance où vous pouvez retrouver notre équipe locale à Fès.',
          'Los directorios de viaje y webs de opiniones de confianza donde puedes encontrar a nuestro equipo local en Fez.',
        ),
        ...(image ? { image } : {}), links: [],
      },
      {
        id: 'listings', type: 'cardGrid', variant: 'overview', enabled: true, cards: buildPartnerCards(links),
        title: copy('Our Partners & Profiles', 'Nos partenaires et profils', 'Nuestros socios y perfiles'),
        description: copy(
          'Each card opens the website in a new tab.',
          'Chaque carte ouvre le site dans un nouvel onglet.',
          'Cada tarjeta abre la web en una pestaña nueva.',
        ),
      },
      {
        id: 'contact', type: 'contact', variant: 'banner', enabled: true,
        eyebrow: copy('Planning a Visit?', 'Vous préparez un séjour ?', '¿Preparas tu visita?'),
        title: copy('Talk to Our Team in Fez', 'Parlez à notre équipe à Fès', 'Habla con nuestro equipo en Fez'),
        description: copy(
          'Questions about a tour or a partnership? Message us on WhatsApp and we will reply personally.',
          'Une question sur une visite ou un partenariat ? Écrivez-nous sur WhatsApp, nous vous répondrons personnellement.',
          '¿Preguntas sobre una visita o una colaboración? Escríbenos por WhatsApp y te responderemos personalmente.',
        ),
        links: [{ id: 'whatsapp', href: whatsappHref, enabled: true, label: copy('Message Us on WhatsApp', 'Écrivez-nous sur WhatsApp', 'Escríbenos por WhatsApp') }],
      },
    ],
  };
}

/** Footer label is the short word; the page itself keeps the longer title. */
export const buildPartnersFooterLink = (page: Pick<CmsPage, 'id'>): CmsLink => ({
  id: PARTNERS_FOOTER_LINK_ID, pageId: page.id, label: copy('Partners', 'Partenaires', 'Socios'), enabled: true,
});

/** WhatsApp link from the document's own number, same rule as the footer. */
export const whatsappHrefFor = (whatsappNumber: string | undefined) => `https://wa.me/${(whatsappNumber || '212719603009').replace(/[^0-9]/g, '')}`;
