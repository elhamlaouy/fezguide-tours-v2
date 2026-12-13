import React, { useEffect, useState } from 'react';
import type { CmsDocument, CmsProduct } from '../cms/schema';
import type { Language } from '../types';
import { localizedText } from '../cms/render-utils';
import { pageRates, priceEquivalents } from '../cms/exchange-rates';
import { workspaceText } from './editor-workspace';

export const PRICE_CURRENCIES = ['EUR', 'MAD', 'USD'] as const;
type Currency = typeof PRICE_CURRENCIES[number];
type Price = NonNullable<CmsProduct['price']>;
/** Other currencies are calculated from the main price (src/cms/exchange-rates.ts), so nothing else is stored. */
export type PriceChange = { price: Price };
interface Props {
  document: CmsDocument; productId: string; language: Language; disabled?: boolean;
  onChange: (productId: string, change: PriceChange) => void;
  onPendingChange: (pending: boolean) => void;
}

/** A private form buffer: incomplete numbers never replace a valid public price. */
export function PriceEditor({ document, productId, language, disabled = false, onChange, onPendingChange }: Props) {
  const product = document.products.find(item => item.id === productId);
  const [amount, setAmount] = useState(String(product?.price?.amount ?? ''));
  const [currency, setCurrency] = useState<Currency>(product?.price?.currency ?? 'EUR');
  const [basis, setBasis] = useState<Price['basis']>(product?.price?.basis ?? 'person');
  const [pending, setPending] = useState(false);
  const [conflictChoice, setConflictChoice] = useState(false);
  const openedPrice = React.useRef(product?.price);
  const t = (key: string) => workspaceText(key, language);
  useEffect(() => { onPendingChange(pending); }, [pending, onPendingChange]);
  useEffect(() => {
    if (pending) return;
    setAmount(String(product?.price?.amount ?? '')); setCurrency(product?.price?.currency ?? 'EUR'); setBasis(product?.price?.basis ?? 'person');
  }, [product?.price, pending]);
  if (!product) return null;
  const price = product.price ?? { amount: 0, currency: 'EUR' as const, basis: 'person' as const };
  const mirror = product.practicalInfo?.[`price${price.currency}`];
  const conflict = product.price && mirror !== undefined && mirror !== price.amount;
  const blocked = disabled || Boolean(conflict && !conflictChoice);
  const numberValid = (value: string) => value.trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1000000;
  const valid = numberValid(amount);
  const commitMain = (nextAmount: string, nextCurrency: Currency, nextBasis: Price['basis'], force = false) => {
    if (disabled || (!force && blocked) || !numberValid(nextAmount)) { setPending(!numberValid(nextAmount)); return; }
    onChange(product.id, { price: { amount: Number(nextAmount), currency: nextCurrency, basis: nextBasis } });
    setPending(false);
  };
  // Detection is advisory only. Never replace prices inside arbitrary authored copy.
  const independentCopy = document.pages.filter(page => page.productId === product.id).flatMap(page => page.sections.filter(section => {
    const copy = JSON.stringify(section);
    return /[0-9]/.test(copy) && /(?:EUR|MAD|USD|€|\$)/.test(copy);
  }).map(section => `${localizedText(page.title, language) || page.id} · ${section.id}`));
  const automatic = valid ? priceEquivalents({ price: { amount: Number(amount), currency, basis } }, pageRates()) : '';
  return <section className="cms-price-editor" data-price-editor={product.id} onChangeCapture={event => { if (disabled) event.stopPropagation(); }}>
    <h2>{t('pricing')}: {localizedText(product.title, language)}</h2>
    <p className="cms-admin-note">{t('pricingHelp')}</p>
    {independentCopy.length > 0 && <p className="cms-admin-note" data-price-copy-warning>{t('independentPriceCopy')}: {independentCopy.join(', ')}</p>}
    {conflict && <div data-price-conflict role="alert"><p>{t('priceConflict')}</p><p>{t('mainAmount')}: {price.amount} {price.currency} · {t('compatPrice')}: {mirror} {price.currency}</p><button type="button" name="use-main-price" disabled={disabled} onClick={() => { setAmount(String(price.amount)); setCurrency(price.currency); setConflictChoice(true); commitMain(String(price.amount), price.currency, basis, true); }}>{t('useMainPrice')}</button><button type="button" name="use-compat-price" disabled={disabled} onClick={() => { setAmount(String(mirror)); setCurrency(price.currency); setConflictChoice(true); commitMain(String(mirror), price.currency, basis, true); }}>{t('useCompatPrice')}</button></div>}
    <label>{t('mainAmount')}<input name="price-amount" disabled={blocked} type="number" min="0" max="1000000" step="any" value={amount} aria-invalid={!valid} onChange={event => { setAmount(event.target.value); commitMain(event.target.value, currency, basis); }} /></label>
    {!valid && <p role="alert">{t('priceInvalid')}</p>}
    <label>{t('priceCurrency')}<select name="price-currency" disabled={blocked} value={currency} onChange={event => { if (PRICE_CURRENCIES.includes(event.target.value as Currency)) { const next = event.target.value as Currency; setCurrency(next); commitMain(amount, next, basis); } }}>{PRICE_CURRENCIES.map(item => <option key={item} value={item}>{item}</option>)}</select></label>
    <label>{t('priceBasis')}<select name="price-basis" disabled={blocked} value={basis} onChange={event => { if (['person','group','vehicle'].includes(event.target.value)) { const next = event.target.value as Price['basis']; setBasis(next); commitMain(amount, currency, next); } }}>{(['person','group','vehicle'] as const).map(item => <option key={item} value={item}>{t(`per-${item}`)}</option>)}</select></label>
    <p className="cms-admin-note">{t('sharedPrice')}: {document.pages.filter(page => page.productId === product.id || page.sections.some(section => section.type === 'productGrid' ? section.productIds.includes(product.id) : section.type === 'cta' && section.productId === product.id)).map(page => localizedText(page.title, language) || page.id).join(', ')}</p>
    <div data-price-automatic><p><strong>{t('autoEquivalents')}:</strong> <span data-price-automatic-value>{automatic || '—'}</span></p><p className="cms-admin-note">{t('autoEquivalentsHelp')}</p></div>
    <div className="cms-array-actions"><button type="button" name="apply-price" disabled={!valid || blocked} onClick={() => {
      if (blocked || !valid) return;
      onChange(product.id, { price: { amount: Number(amount), currency, basis } }); setPending(false); setConflictChoice(false);
    }}>{t('applyPrice')}</button><button type="button" name="cancel-price" disabled={disabled} onClick={() => {
      const price = openedPrice.current ?? product.price;
      if (!price) return;
      setAmount(String(price.amount)); setCurrency(price.currency); setBasis(price.basis);
      setPending(false); setConflictChoice(false);
      onChange(product.id, { price });
    }}>{t('cancelPrice')}</button></div>
  </section>;
}
