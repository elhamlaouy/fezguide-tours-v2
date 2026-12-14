// Approximate MAD / USD / EUR equivalents of a tour price, calculated from the tour's main price with the
// day's exchange rates. The Worker fetches the rates (worker/exchange-rates.ts) and embeds them in each page
// as <script id="fx-rates" type="application/json">; without them (editor preview, rates service down and
// nothing cached) the built-in backup rates below are used.
import type { CmsProduct } from './schema';

export type FxCurrency = 'EUR' | 'MAD' | 'USD';
/** Units of each currency for 1 EUR, and the day the rates are for (YYYY-MM-DD). */
export interface FxRates { date: string; mad: number; usd: number }

/** Backup only, used when no fetched rates are available. Live rates on 13 December 2026: 1 EUR = 11.01 MAD = 1.079 USD. */
export const FALLBACK_RATES: FxRates = { date: 'fallback', mad: 11, usd: 1.08 };

/** Accept only plausible rates: a broken or hostile response can never show absurd prices. */
export function validRates(value: unknown): value is FxRates {
  const rates = value as Partial<FxRates> | null;
  return Boolean(rates) && typeof rates!.date === 'string' && /^(?:\d{4}-\d{2}-\d{2}|fallback)$/.test(rates!.date)
    && typeof rates!.mad === 'number' && Number.isFinite(rates!.mad) && rates!.mad >= 8 && rates!.mad <= 14
    && typeof rates!.usd === 'number' && Number.isFinite(rates!.usd) && rates!.usd >= 0.8 && rates!.usd <= 1.6;
}

const perEur = (rates: FxRates, currency: FxCurrency) => currency === 'EUR' ? 1 : currency === 'MAD' ? rates.mad : rates.usd;
/** MAD to the nearest 5, EUR and USD to the nearest whole unit. */
const rounded = (value: number, currency: FxCurrency) => currency === 'MAD' ? Math.round(value / 5) * 5 : Math.round(value);

export function convertPrice(amount: number, from: FxCurrency, to: FxCurrency, rates: FxRates): number {
  return rounded(amount / perEur(rates, from) * perEur(rates, to), to);
}

/** "≈ 325 MAD · ≈ $35" for a €30 price: every currency except the price's own, in a fixed order. */
export function priceEquivalents(product: Pick<CmsProduct, 'price'> | undefined, rates: FxRates): string {
  const price = product?.price;
  if (!price || typeof price.amount !== 'number' || !Number.isFinite(price.amount) || price.amount <= 0) return '';
  return (['MAD', 'EUR', 'USD'] as const).filter(currency => currency !== price.currency).map(currency => {
    const value = convertPrice(price.amount, price.currency, currency, rates);
    return currency === 'EUR' ? `≈ €${value}` : currency === 'USD' ? `≈ $${value}` : `≈ ${value} MAD`;
  }).join(' · ');
}

/** Owner text can say "1 EUR ≈ {rate} MAD": the site writes the day's EUR->MAD rate there (e.g. 11.01). */
export const RATE_TOKEN = '{rate}';
export const formatRate = (rates: FxRates) => rates.mad.toFixed(2);
export const withRate = (text: string, rates: FxRates) => text.split(RATE_TOKEN).join(formatRate(rates));

/** Products no longer store hand-typed MAD/USD equivalents: they are calculated. EUR stays (main-price mirror). */
export function withoutStoredEquivalents<T extends Pick<CmsProduct, 'practicalInfo'>>(product: T): T {
  if (!product.practicalInfo || (!('priceMAD' in product.practicalInfo) && !('priceUSD' in product.practicalInfo))) return product;
  const { priceMAD: _mad, priceUSD: _usd, ...practicalInfo } = product.practicalInfo;
  return { ...product, practicalInfo };
}

/** The rates the Worker embedded in this page, or the backup rates. */
export function pageRates(): FxRates {
  if (typeof document === 'undefined') return FALLBACK_RATES;
  try {
    const parsed: unknown = JSON.parse(document.getElementById('fx-rates')?.textContent ?? 'null');
    return validRates(parsed) ? parsed : FALLBACK_RATES;
  } catch {
    return FALLBACK_RATES;
  }
}
