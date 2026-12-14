import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'tsx/esm/api';
register();
const { FALLBACK_RATES, convertPrice, priceEquivalents, validRates, withoutStoredEquivalents, pageRates } = await import('../src/cms/exchange-rates.ts');
const { currentRates, parseRates, ratesScript, resetRatesForTests, RATE_SOURCES } = await import('../worker/exchange-rates.ts');

const TODAY = { date: '2026-12-13', mad: 10.62, usd: 1.08 };
const body = (rates = TODAY) => ({ date: rates.date, eur: { mad: rates.mad, usd: rates.usd, gbp: 0.85 } });
const json = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
function memoryCache() {
  const store = new Map();
  return { store, match: async key => store.has(key) ? new Response(store.get(key)) : undefined, put: async (key, response) => { store.set(key, await response.text()); } };
}
function fakeFetch(handlers) {
  const calls = [];
  const fetch = async (url) => { calls.push(String(url)); const handler = handlers[calls.length - 1] ?? handlers.at(-1); return handler(String(url)); };
  return { fetch, calls };
}

test('equivalents are calculated from the main price: MAD to the nearest 5, EUR and USD to the nearest 1', () => {
  assert.equal(priceEquivalents({ price: { amount: 30, currency: 'EUR', basis: 'person' } }, TODAY), '≈ 320 MAD · ≈ $32');
  assert.equal(priceEquivalents({ price: { amount: 30, currency: 'EUR', basis: 'person' } }, FALLBACK_RATES), '≈ 330 MAD · ≈ $32');
  assert.equal(priceEquivalents({ price: { amount: 180, currency: 'EUR', basis: 'vehicle' } }, TODAY), '≈ 1910 MAD · ≈ $194');
  // Other base currencies convert through EUR, and the price's own currency is never repeated.
  assert.equal(priceEquivalents({ price: { amount: 1000, currency: 'MAD', basis: 'group' } }, TODAY), '≈ €94 · ≈ $102');
  assert.equal(priceEquivalents({ price: { amount: 108, currency: 'USD', basis: 'group' } }, TODAY), '≈ 1060 MAD · ≈ €100');
  assert.equal(convertPrice(30, 'EUR', 'EUR', TODAY), 30);
  for (const price of [undefined, { amount: 0, currency: 'EUR', basis: 'person' }, { amount: NaN, currency: 'EUR', basis: 'person' }]) assert.equal(priceEquivalents({ price }, TODAY), '');
});

test('only plausible rates are accepted, so a broken source can never show absurd prices', () => {
  assert.equal(validRates(TODAY), true);
  assert.equal(validRates(FALLBACK_RATES), true);
  for (const bad of [null, {}, { ...TODAY, mad: 1062 }, { ...TODAY, mad: 0 }, { ...TODAY, usd: 108 }, { ...TODAY, usd: '1.08' }, { ...TODAY, date: '<script>' }, { ...TODAY, mad: Infinity }]) assert.equal(validRates(bad), false, JSON.stringify(bad));
  assert.deepEqual(parseRates(body()), TODAY);
  assert.equal(parseRates({ date: '2026-12-13', eur: { mad: 1062, usd: 1.08 } }), undefined);
  assert.equal(parseRates({ date: 'fallback', eur: { mad: 10.6, usd: 1.08 } }), undefined, 'a source cannot claim to be the backup');
  assert.equal(parseRates('nonsense'), undefined);
});

test('the page reads the rates the Worker embedded, or the backup rates', async () => {
  const { Window } = await import('happy-dom');
  const window = new Window();
  globalThis.document = window.document;
  try {
    assert.deepEqual(pageRates(), FALLBACK_RATES, 'no tag');
    document.body.innerHTML = ratesScript(TODAY);
    assert.equal(document.body.innerHTML, '<script id="fx-rates" type="application/json">{"date":"2026-12-13","mad":10.62,"usd":1.08}</script>');
    assert.deepEqual(pageRates(), TODAY);
    document.body.innerHTML = '<script id="fx-rates" type="application/json">{"date":"2026-12-13","mad":999,"usd":1.08}</script>';
    assert.deepEqual(pageRates(), FALLBACK_RATES, 'implausible tag');
    document.body.innerHTML = '<script id="fx-rates" type="application/json">{oops</script>';
    assert.deepEqual(pageRates(), FALLBACK_RATES, 'broken tag');
  } finally { delete globalThis.document; await window.happyDOM.close(); }
});

test('stored hand-typed MAD/USD numbers are dropped; the EUR mirror and other facts stay', () => {
  const product = { id: 'x', price: { amount: 30, currency: 'EUR', basis: 'person' }, practicalInfo: { duration: { en: '3h', fr: '3h', es: '3h' }, priceEUR: 30, priceMAD: 1900, priceUSD: 191 } };
  assert.deepEqual(withoutStoredEquivalents(product).practicalInfo, { duration: product.practicalInfo.duration, priceEUR: 30 });
  const clean = { id: 'y', practicalInfo: { priceEUR: 30 } };
  assert.equal(withoutStoredEquivalents(clean), clean);
});

test('Worker: fetches the day\'s rates once, remembers them, and caches them for other isolates', async () => {
  const cache = memoryCache();
  let now = 1_000_000;
  const { fetch, calls } = fakeFetch([() => json(body())]);
  resetRatesForTests({ fetch, cache, now: () => now });
  try {
    assert.deepEqual(await currentRates(), TODAY);
    assert.deepEqual(calls, [RATE_SOURCES[0]]);
    now += 60 * 60 * 1000;
    assert.deepEqual(await currentRates(), TODAY, 'still fresh after an hour');
    assert.equal(calls.length, 1);
    // A new isolate (empty memory) reuses the shared cache instead of calling the service.
    resetRatesForTests({ fetch, cache, now: () => now });
    assert.deepEqual(await currentRates(), TODAY);
    assert.equal(calls.length, 1);
  } finally { resetRatesForTests(); }
});

test('Worker: when stale, visitors get the known rates at once and the refresh runs in the background', async () => {
  const cache = memoryCache();
  let now = 1_000_000;
  const tomorrow = { date: '2026-12-14', mad: 10.7, usd: 1.09 };
  const responses = [() => json(body()), () => json(body(tomorrow))];
  const { fetch, calls } = fakeFetch(responses);
  resetRatesForTests({ fetch, cache, now: () => now });
  try {
    await currentRates();
    now += 7 * 60 * 60 * 1000;
    const background = [];
    assert.deepEqual(await currentRates({ waitUntil: promise => background.push(promise) }), TODAY, 'no waiting for the refresh');
    assert.equal(background.length, 1);
    await Promise.all(background);
    assert.deepEqual(await currentRates(), tomorrow);
    assert.equal(calls.length, 2);
  } finally { resetRatesForTests(); }
});

test('Worker: the second mirror is used when the first fails, and the backup rates when both fail', async () => {
  let now = 1_000_000;
  const second = fakeFetch([() => new Response('down', { status: 503 }), () => json(body())]);
  resetRatesForTests({ fetch: second.fetch, now: () => now });
  try {
    assert.deepEqual(await currentRates(), TODAY);
    assert.deepEqual(second.calls, RATE_SOURCES);
    // Both down with nothing known: backup rates, never an error, and no retry storm on every request.
    const down = fakeFetch([() => { throw new Error('network'); }]);
    resetRatesForTests({ fetch: down.fetch, now: () => now });
    assert.deepEqual(await currentRates(), FALLBACK_RATES);
    assert.equal(down.calls.length, 2);
    assert.deepEqual(await currentRates(), FALLBACK_RATES);
    assert.equal(down.calls.length, 2, 'retries wait a while');
    // Garbage from both mirrors is treated like an outage; the last good rates stay.
    const good = fakeFetch([() => json(body()), () => json({ date: '2026-12-14', eur: { mad: 5000, usd: 1 } })]);
    resetRatesForTests({ fetch: good.fetch, now: () => now });
    await currentRates();
    now += 7 * 60 * 60 * 1000;
    const background = [];
    assert.deepEqual(await currentRates({ waitUntil: promise => background.push(promise) }), TODAY);
    await Promise.all(background);
    assert.deepEqual(await currentRates(), TODAY, 'implausible new rates are rejected');
  } finally { resetRatesForTests(); }
});

test('Worker: a slow first fetch never holds a visitor for long', async () => {
  const never = () => new Promise(() => {});
  resetRatesForTests({ fetch: never, now: () => 1_000_000 });
  try {
    const started = Date.now();
    assert.deepEqual(await currentRates(), FALLBACK_RATES);
    assert.ok(Date.now() - started < 2500, `waited ${Date.now() - started} ms`);
  } finally { resetRatesForTests(); }
});

test('live cleanup removes stored MAD/USD equivalents with SQL that equals the pure function, guarded and reversible', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { createCmsSeed } = await import('../src/cms/seed.ts');
  const { validateCmsDocument } = await import('../src/cms/schema.ts');
  const { removeStoredEquivalentsFromDocument, buildRemoveEquivalentsSql, buildRollbackSql } = await import('../src/cms/live-patches.ts');
  // Live-shaped: products still carry the old hand-typed numbers (the Medina tour's €30 next to 1900 MAD / 191 USD).
  const live = createCmsSeed();
  live.products.find(p => p.id === 'our-fez-tours').price.amount = 30;
  live.products.find(p => p.id === 'our-fez-tours').practicalInfo = { ...live.products.find(p => p.id === 'our-fez-tours').practicalInfo, priceEUR: 30, priceMAD: 1900, priceUSD: 191 };
  live.products.find(p => p.id === 'our-food-tours').practicalInfo.priceMAD = 550;
  assert.equal(validateCmsDocument(live).valid, true);
  const expected = removeStoredEquivalentsFromDocument(live);
  assert.ok(expected.products.every(p => !('priceMAD' in (p.practicalInfo ?? {})) && !('priceUSD' in (p.practicalInfo ?? {}))));
  assert.equal(expected.products.find(p => p.id === 'our-fez-tours').practicalInfo.priceEUR, 30);
  assert.deepEqual({ ...expected, products: [] }, { ...live, products: [] }, 'nothing outside products changes');
  assert.deepEqual(removeStoredEquivalentsFromDocument(expected), expected, 'idempotent');
  assert.throws(() => buildRemoveEquivalentsSql(expected, { base: 9 }), /nothing to apply/);
  const BASE = 346, raw = JSON.stringify(live), sqlite = new DatabaseSync(':memory:');
  try {
    for (const name of ['0004_cms_schema.sql', '0005_cms_media.sql', '0006_cms_budgets.sql', '0007_cms_revision_budget_300mb.sql', '0008_cms_revision_retention.sql']) sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    sqlite.prepare("INSERT INTO cms_revisions VALUES (?, ?, 'publish', 'owner', '2026-12-13T21:33:00.000Z', NULL)").run(BASE, raw);
    sqlite.prepare('UPDATE cms_documents SET version = ?, draft_revision = ?, published_revision = ? WHERE id = 1').run(BASE, BASE, BASE);
    const pointer = () => sqlite.prepare('SELECT published_revision AS p FROM cms_documents WHERE id = 1').get().p;
    // A reordered product list (an owner edit) makes the paths unsafe: the guard refuses.
    const reordered = structuredClone(live); reordered.products.reverse();
    sqlite.exec(buildRemoveEquivalentsSql(reordered, { base: BASE }));
    assert.equal(pointer(), BASE);
    sqlite.exec(buildRemoveEquivalentsSql(live, { base: BASE - 1 }));
    assert.equal(pointer(), BASE, 'stale base changes nothing');
    sqlite.exec(buildRemoveEquivalentsSql(live, { base: BASE, now: '2026-12-13T22:00:00.000Z' }));
    assert.equal(pointer(), BASE + 1);
    const stored = JSON.parse(sqlite.prepare('SELECT document FROM cms_revisions WHERE version = ?').get(BASE + 1).document);
    assert.deepEqual(stored, expected, 'SQL result deep-equals the function result');
    assert.equal(validateCmsDocument(stored, { parsedJson: true, sizeCheckedByCaller: true }).valid, true);
    sqlite.exec(buildRollbackSql({ base: BASE }));
    assert.equal(sqlite.prepare('SELECT document FROM cms_revisions WHERE version = ?').get(pointer()).document, raw, 'rollback restores the original');
  } finally { sqlite.close(); }
});

test('"{rate}" in owner text becomes the day\'s rate with two decimals', async () => {
  const { withRate, formatRate } = await import('../src/cms/exchange-rates.ts');
  assert.equal(formatRate(TODAY), '10.62');
  assert.equal(withRate('Approximate conversion: 1 EUR ≈ {rate} MAD ({rate})', TODAY), 'Approximate conversion: 1 EUR ≈ 10.62 MAD (10.62)');
  assert.equal(withRate('No placeholder', TODAY), 'No placeholder');
});

test('live cleanup turns the typed Travel Tips rate into {rate} with SQL equal to the function, guarded and reversible', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { readFileSync } = await import('node:fs');
  const { createCmsSeed } = await import('../src/cms/seed.ts');
  const { validateCmsDocument } = await import('../src/cms/schema.ts');
  const { useRateTokenInTravelTips, buildRateTokenSql, buildRollbackSql } = await import('../src/cms/live-patches.ts');
  const live = createCmsSeed();
  const item = () => live.pages.find(p => p.id === 'travel-tips').sections.find(s => s.id === 'currency-estimator').items[0];
  item().description = { en: 'Approximate conversion: 1 EUR ≈ 10.8 MAD', fr: 'Approximate conversion: 1 EUR ≈ 10.8 MAD', es: 'Conversión aproximada: 1 EUR ≈ 10,8 MAD' };
  const expected = useRateTokenInTravelTips(live);
  const after = expected.pages.find(p => p.id === 'travel-tips').sections.find(s => s.id === 'currency-estimator').items[0].description;
  assert.deepEqual(after, { en: 'Approximate conversion: 1 EUR ≈ {rate} MAD', fr: 'Approximate conversion: 1 EUR ≈ {rate} MAD', es: 'Conversión aproximada: 1 EUR ≈ {rate} MAD' });
  assert.deepEqual(useRateTokenInTravelTips(expected), expected, 'idempotent');
  assert.throws(() => buildRateTokenSql(expected, { base: 9 }), /nothing to apply/);
  const BASE = 347, raw = JSON.stringify(live), sqlite = new DatabaseSync(':memory:');
  try {
    for (const name of ['0004_cms_schema.sql', '0005_cms_media.sql', '0006_cms_budgets.sql', '0007_cms_revision_budget_300mb.sql', '0008_cms_revision_retention.sql']) sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8'));
    sqlite.prepare("INSERT INTO cms_revisions VALUES (?, ?, 'publish', 'owner', 'x', NULL)").run(BASE, raw);
    sqlite.prepare('UPDATE cms_documents SET version = ?, draft_revision = ?, published_revision = ? WHERE id = 1').run(BASE, BASE, BASE);
    const pointer = () => sqlite.prepare('SELECT published_revision AS p FROM cms_documents WHERE id = 1').get().p;
    // The owner already changed the sentence: the guard refuses to overwrite it.
    const edited = structuredClone(live); edited.pages.find(p => p.id === 'travel-tips').sections.find(s => s.id === 'currency-estimator').items[0].description.en = 'Approximate conversion: 1 EUR ≈ 9 MAD';
    sqlite.exec(buildRateTokenSql(edited, { base: BASE }));
    assert.equal(pointer(), BASE);
    sqlite.exec(buildRateTokenSql(live, { base: BASE }));
    assert.equal(pointer(), BASE + 1);
    const stored = JSON.parse(sqlite.prepare('SELECT document FROM cms_revisions WHERE version = ?').get(BASE + 1).document);
    assert.deepEqual(stored, expected, 'SQL result deep-equals the function result');
    assert.equal(validateCmsDocument(stored).valid, true);
    sqlite.exec(buildRollbackSql({ base: BASE }));
    assert.equal(sqlite.prepare('SELECT document FROM cms_revisions WHERE version = ?').get(pointer()).document, raw);
  } finally { sqlite.close(); }
});
