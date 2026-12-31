/** Exact batch prices: abbreviated resource totals are unsuitable for purchase decisions. */
import { exactUSD } from './currency';

export interface BatchCost { totalCost: number; baseCost: number; surcharge: number; }

export function batchCostSummary(quote: BatchCost, quantity: number, available: number): {
  total: string; budget: string; breakdown: string; affordable: boolean;
} {
  const affordable = available >= quote.totalCost;
  return {
    total: `${exactUSD(quote.totalCost)} total · ${quantity}×`,
    budget: `${exactUSD(available)} available · ${affordable ? `${exactUSD(available - quote.totalCost)} left after order` : `Need ${exactUSD(quote.totalCost - available)} more`}`,
    breakdown: quote.surcharge > 0
      ? `${exactUSD(quote.baseCost)} base + ${exactUSD(quote.surcharge)} capacity surcharge`
      : 'Standard capacity · no surcharge',
    affordable,
  };
}
