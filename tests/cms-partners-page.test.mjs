import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { register } from 'tsx/esm/api';
register();
registerHooks({ load(url, context, nextLoad) { if (url.endsWith('.css')) return { format: 'module', source: 'export default "";', shortCircuit: true }; return nextLoad(url, context); } });
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { createCmsSeed } = await import('../src/cms/seed.ts');
const { validateCmsDocument, withinByteLimit } = await import('../src/cms/schema.ts');
const { resolveRoute, pagePath } = await import('../src/cms/routing.ts');
const { SectionRenderer } = await import('../src/cms/SectionRenderer.tsx');
const { PARTNERS_PAGE_ID, PARTNERS_FOOTER_LINK_ID, buildPartnersPage, whatsappHrefFor } = await import('../src/cms/partners-page.ts');
const { MERIDIAN_DISPATCH_URL } = await import('../src/cms/public-document.ts');
const { addPartnersPageToDocument, buildPartnersApplySql, buildRollbackSql, LIVE_PATCH_ACTOR } = await import('../src/cms/live-patches.ts');
const { MAX_DOCUMENT_BYTES } = await import('../worker/cms-store.ts');

const LANGUAGES = ['en', 'fr', 'es'];
const page = document => document.pages.find(item => item.id === PARTNERS_PAGE_ID);
const cardsOf = document => page(document).sections.find(section => section.id === 'listings').cards;
const renderCards = (document, language) => renderToStaticMarkup(createElement(SectionRenderer, {
  document, page: page(document), section: page(document).sections.find(section => section.id === 'listings'), language, titleTag: 'h2', onNavigate() {}, onBook() {},
}));

test('seed has the Partners & Listings page in EN, FR and ES, valid, with the footer link last', () => {
  const seed = createCmsSeed();
  assert.equal(validateCmsDocument(seed).valid, true);
  const partners = page(seed);
  assert.deepEqual([partners.slug, partners.kind, partners.enabled], ['partners', 'landing', true]);
  assert.deepEqual(partners.sections.map(section => section.type), ['hero', 'cardGrid', 'contact']);
  for (const language of LANGUAGES) {
    assert.ok(partners.title[language] && partners.seo.title[language] && partners.seo.description[language], language);
    assert.ok(partners.seo.title[language].length <= 42, `${language} SEO title fits the editor counter`);
    assert.ok(partners.seo.description[language].length <= 155, `${language} SEO description fits`);
    const path = pagePath(seed, PARTNERS_PAGE_ID, language);
    assert.equal(path, language === 'en' ? '/partners' : `/${language}/partners`);
    const route = resolveRoute(new URL(path, 'https://fezguidetours.com'), seed);
    assert.equal(route.page?.id ?? route.pageId, PARTNERS_PAGE_ID, path);
  }
  assert.deepEqual(seed.footer.links.at(-1), { id: PARTNERS_FOOTER_LINK_ID, pageId: PARTNERS_PAGE_ID, label: { en: 'Partners', fr: 'Partenaires', es: 'Socios' }, enabled: true });
  assert.ok(!seed.navigation.some(link => link.pageId === PARTNERS_PAGE_ID), 'top menu stays for tours');
  assert.ok(seed.media.some(media => media.id === partners.sections[0].image.mediaId), 'hero photo is in the library');
});

test('cards: Meridian Dispatch first, then Tripadvisor and Google Maps from the contact settings, all https', () => {
  const seed = createCmsSeed();
  const cards = cardsOf(seed);
  assert.deepEqual(cards.map(card => card.id), ['meridian-dispatch', 'tripadvisor', 'google-maps']);
  assert.deepEqual(cards.map(card => card.href), [MERIDIAN_DISPATCH_URL, seed.siteSettings.socialTripadvisor, seed.siteSettings.googleMaps]);
  for (const card of cards) {
    assert.equal(card.pageId, undefined);
    for (const language of LANGUAGES) assert.ok(card.title[language] && card.description[language] && card.badge[language], `${card.id} ${language}`);
  }
  // A missing or non-https profile simply leaves its card out.
  const built = buildPartnersPage({ links: { tripadvisor: 'http://example.com', googleMaps: undefined }, whatsappHref: whatsappHrefFor('212600000001') });
  assert.deepEqual(built.sections[1].cards.map(card => card.id), ['meridian-dispatch']);
  assert.equal(built.sections[2].links[0].href, 'https://wa.me/212600000001');
});

test('card web addresses must be https and cannot be combined with a page link', () => {
  const bad = (mutate) => { const document = createCmsSeed(); mutate(cardsOf(document)[0]); return validateCmsDocument(document).valid; };
  assert.equal(bad(card => { card.href = 'http://www.meridiandispatch.com/'; }), false);
  assert.equal(bad(card => { card.href = 'javascript:alert(1)'; }), false);
  assert.equal(bad(card => { card.href = 'mailto:a@b.co'; }), false);
  assert.equal(bad(card => { card.pageId = 'home'; }), false);
  assert.equal(bad(card => { card.href = 'https://example.com/ok'; }), true);
});

test('external cards open in a new tab with a localized "Visit website" cue; page cards are unchanged', () => {
  const seed = createCmsSeed();
  const visit = { en: 'Visit website', fr: 'Voir le site', es: 'Visitar la web' };
  for (const language of LANGUAGES) {
    const html = renderCards(seed, language);
    assert.equal((html.match(/<a class="cms-card cms-card-external" href="https:\/\/[^"]+" target="_blank" rel="noopener noreferrer">/g) ?? []).length, 3, language);
    assert.ok(html.includes(`href="${MERIDIAN_DISPATCH_URL}"`));
    assert.equal((html.match(new RegExp(`${visit[language]}<span aria-hidden="true"> ↗</span>`, 'g')) ?? []).length, 3, language);
  }
  // The owner can rename the cue in the UI-copy editor.
  seed.uiCopy['ui.card.visitWebsite'] = { en: 'Open profile', fr: 'Ouvrir', es: 'Abrir' };
  assert.match(renderCards(seed, 'en'), /Open profile/);
  // An unsafe href that slipped past validation never becomes a link.
  cardsOf(seed)[0].href = 'javascript:alert(1)';
  assert.equal((renderCards(seed, 'en').match(/cms-card-external/g) ?? []).length, 2);
});

test('addPartnersPageToDocument adds the page and appends the footer link, idempotently, touching nothing else', () => {
  const live = createCmsSeed();
  live.pages = live.pages.filter(item => item.id !== PARTNERS_PAGE_ID);
  live.footer.links = live.footer.links.filter(link => link.id !== PARTNERS_FOOTER_LINK_ID);
  live.siteSettings.googleMaps = 'https://maps.app.goo.gl/owner-sentinel';
  const frozen = structuredClone(live);
  const after = addPartnersPageToDocument(live);
  assert.deepEqual(live, frozen, 'input is not mutated');
  assert.equal(after.pages.length, live.pages.length + 1);
  assert.equal(cardsOf(after).find(card => card.id === 'google-maps').href, 'https://maps.app.goo.gl/owner-sentinel', 'uses the live contact settings');
  assert.equal(after.footer.links.at(-1).id, PARTNERS_FOOTER_LINK_ID);
  const rest = value => { const copy = structuredClone(value); copy.pages = copy.pages.filter(item => item.id !== PARTNERS_PAGE_ID); copy.footer.links = copy.footer.links.filter(link => link.id !== PARTNERS_FOOTER_LINK_ID); return copy; };
  assert.deepEqual(rest(after), live);
  assert.equal(validateCmsDocument(after).valid, true);
  assert.deepEqual(addPartnersPageToDocument(after), after);
  const seed = createCmsSeed();
  assert.deepEqual(addPartnersPageToDocument(seed), seed, 'a fresh seed already has it');
  const taken = structuredClone(live);
  taken.pages.find(item => item.id === 'about').slug = 'partners';
  assert.throws(() => addPartnersPageToDocument(taken), /already uses the web address/);
});

test('apply SQL equals the pure function on a D1-shaped database, is guarded, and rolls back', () => {
  const MIGRATIONS = ['0004_cms_schema.sql', '0005_cms_media.sql', '0006_cms_budgets.sql', '0007_cms_revision_budget_300mb.sql', '0008_cms_revision_retention.sql'];
  const BASE = 345, NOW = '2026-12-13T12:00:00.000Z';
  const live = createCmsSeed();
  live.pages = live.pages.filter(item => item.id !== PARTNERS_PAGE_ID);
  live.footer.links = live.footer.links.filter(link => link.id !== PARTNERS_FOOTER_LINK_ID);
  const raw = JSON.stringify(live);
  const sqlite = new DatabaseSync(':memory:');
  try {
    sqlite.exec('PRAGMA foreign_keys=ON');
    for (const name of MIGRATIONS) sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    sqlite.prepare("INSERT INTO cms_revisions VALUES (?, ?, 'draft', 'owner', ?, NULL)").run(BASE - 1, raw, '2026-12-09T13:00:00.000Z');
    sqlite.prepare("INSERT INTO cms_revisions VALUES (?, ?, 'publish', 'owner', ?, ?)").run(BASE, raw, '2026-12-09T13:28:47.431Z', BASE - 1);
    sqlite.prepare('UPDATE cms_documents SET version = ?, draft_revision = ?, published_revision = ? WHERE id = 1').run(BASE, BASE, BASE);
    const pointers = () => ({ ...sqlite.prepare('SELECT version, draft_revision AS draft, published_revision AS published FROM cms_documents WHERE id = 1').get() });
    // Guard: a stale base does nothing.
    sqlite.exec(buildPartnersApplySql(live, { base: BASE - 1, now: NOW }));
    assert.deepEqual(pointers(), { version: BASE, draft: BASE, published: BASE });
    const sql = buildPartnersApplySql(live, { base: BASE, now: NOW });
    assert.ok(sql.length < 12_000, 'SQL is small, not the whole document');
    sqlite.exec(sql);
    assert.deepEqual(pointers(), { version: BASE + 1, draft: BASE + 1, published: BASE + 1 });
    const row = sqlite.prepare('SELECT * FROM cms_revisions WHERE version = ?').get(BASE + 1);
    assert.deepEqual([row.kind, row.actor, row.source_revision], ['publish', LIVE_PATCH_ACTOR, BASE]);
    assert.deepEqual(JSON.parse(row.document), addPartnersPageToDocument(live), 'SQL result deep-equals the function result');
    assert.equal(validateCmsDocument(JSON.parse(row.document), { parsedJson: true, sizeCheckedByCaller: true }).valid, true);
    assert.ok(withinByteLimit(row.document, MAX_DOCUMENT_BYTES));
    // Re-running is a no-op.
    sqlite.exec(sql);
    assert.deepEqual(pointers(), { version: BASE + 1, draft: BASE + 1, published: BASE + 1 });
    assert.throws(() => buildPartnersApplySql(JSON.parse(row.document), { base: BASE + 1 }), /already has the Partners page/);
    // Rollback restores the exact base document as a new revision.
    sqlite.exec(buildRollbackSql({ base: BASE, now: NOW }));
    assert.deepEqual(pointers(), { version: BASE + 2, draft: BASE + 2, published: BASE + 2 });
    assert.equal(sqlite.prepare('SELECT document FROM cms_revisions WHERE version = ?').get(BASE + 2).document, raw);
  } finally { sqlite.close(); }
});

test('each outside card shows a recognisable brand icon picked from its web address', () => {
  const seed = createCmsSeed();
  const html = renderCards(seed, 'en');
  assert.match(html, /<span class="cms-card-brand cms-card-brand-meridian" aria-hidden="true"><img data-brand-icon="meridian" src="https:\/\/www\.meridiandispatch\.com\/badge\/puffin\.png" alt=""/);
  assert.match(html, /<span class="cms-card-brand cms-card-brand-tripadvisor" aria-hidden="true"><svg/);
  assert.match(html, /<span class="cms-card-brand cms-card-brand-google-maps" aria-hidden="true"><svg/);
  // Any other https address gets a neutral globe; page cards get no brand icon.
  cardsOf(seed)[2].href = 'https://example.com/listing';
  assert.match(renderCards(seed, 'en'), /cms-card-brand-web/);
  // Lookalike hosts are not mistaken for the real brands.
  cardsOf(seed)[1].href = 'https://tripadvisor.com.evil.example/x';
  assert.doesNotMatch(renderCards(seed, 'en'), /cms-card-brand-tripadvisor/);
});
