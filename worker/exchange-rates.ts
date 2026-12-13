// Daily EUR -> MAD / USD rates for the tour price equivalents (src/cms/exchange-rates.ts).
// Source: the free, open-source "currency-api" (no key, no account, updated daily), from two independent
// mirrors. Rates are kept per isolate and in the Cloudflare cache, refreshed in the background every few
// hours. A visitor never waits on the rates service except on the very first request with nothing cached,
// and then at most FIRST_WAIT_MS; if every source fails, the last good rates (or the backup rates) are used.
import { FALLBACK_RATES, validRates, type FxRates } from '../src/cms/exchange-rates';

export const RATE_SOURCES = [
  'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/eur.min.json',
  'https://latest.currency-api.pages.dev/v1/currencies/eur.min.json',
];
const CACHE_KEY = 'https://fx-rates.internal/eur-v1';
const FRESH_MS = 6 * 60 * 60 * 1000;
const RETRY_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 4000;
const FIRST_WAIT_MS = 1500;

interface Stored { rates: FxRates; checkedAt: number }
export interface RatesDeps {
  fetch: typeof fetch;
  cache?: { match(key: string): Promise<Response | undefined>; put(key: string, response: Response): Promise<void> };
  now: () => number;
}
type WaitUntil = { waitUntil(promise: Promise<unknown>): void };

let memory: Stored | undefined;
let testDeps: RatesDeps | undefined;
let refreshing: Promise<void> | undefined;

const defaultDeps = (): RatesDeps => ({
  fetch: (...args) => fetch(...args),
  cache: typeof caches !== 'undefined' ? (caches as unknown as { default: RatesDeps['cache'] }).default : undefined,
  now: () => Date.now(),
});

/** Parse one currency-api response into rates, or undefined if it is not plausible. */
export function parseRates(body: unknown): FxRates | undefined {
  const value = body as { date?: unknown; eur?: { mad?: unknown; usd?: unknown } } | null;
  const rates = { date: value?.date, mad: value?.eur?.mad, usd: value?.eur?.usd };
  return validRates(rates) && rates.date !== 'fallback' ? rates : undefined;
}

async function refresh(deps: RatesDeps): Promise<void> {
  for (const source of RATE_SOURCES) {
    try {
      const response = await deps.fetch(source, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { Accept: 'application/json' } });
      if (!response.ok) continue;
      const rates = parseRates(await response.json());
      if (!rates) continue;
      memory = { rates, checkedAt: deps.now() };
      await deps.cache?.put(CACHE_KEY, new Response(JSON.stringify(memory), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=604800' } })).catch(() => undefined);
      return;
    } catch { /* try the next mirror */ }
  }
  // Every mirror failed: keep what we have and try again a little later, not on every request.
  if (memory) memory = { ...memory, checkedAt: deps.now() - FRESH_MS + RETRY_MS };
  else memory = { rates: FALLBACK_RATES, checkedAt: deps.now() - FRESH_MS + RETRY_MS };
}

/** The rates to embed in a page. Never throws. */
export async function currentRates(ctx?: WaitUntil, deps: RatesDeps = testDeps ?? defaultDeps()): Promise<FxRates> {
  try {
    if (!memory && deps.cache) {
      const cached = await deps.cache.match(CACHE_KEY).then(response => response?.json() as Promise<Stored> | undefined).catch(() => undefined);
      if (cached && validRates(cached.rates) && typeof cached.checkedAt === 'number') memory = cached;
    }
    if (memory && deps.now() - memory.checkedAt < FRESH_MS) return memory.rates;
    const known = memory;
    refreshing ??= refresh(deps).finally(() => { refreshing = undefined; });
    if (known) { ctx?.waitUntil(refreshing); return known.rates; }
    // Nothing known at all (first request, empty cache): wait briefly, then fall back.
    ctx?.waitUntil(refreshing);
    await Promise.race([refreshing, new Promise(resolve => setTimeout(resolve, FIRST_WAIT_MS))]);
    return memory?.rates ?? FALLBACK_RATES;
  } catch {
    return memory?.rates ?? FALLBACK_RATES;
  }
}

/** The script tag the page reads with pageRates(). Numbers and an ISO date only, so it is safe as-is. */
export const ratesScript = (rates: FxRates) => `<script id="fx-rates" type="application/json">${JSON.stringify({ date: rates.date, mad: rates.mad, usd: rates.usd })}</script>`;

/** Test hooks: forget everything, and optionally replace the network and cache. */
export function resetRatesForTests(deps?: RatesDeps) { memory = undefined; refreshing = undefined; testDeps = deps; }
