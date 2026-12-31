import { describe, expect, it } from 'vitest';
import { batchCostSummary } from '../src/product/cost-summary';

describe('quantity-selected purchase totals', () => {
  it('shows the exact total for 20 units and budget after purchase', () => {
    expect(batchCostSummary({ totalCost: 3600, baseCost: 3600, surcharge: 0 }, 20, 4321)).toEqual({
      total: '$3,600,000 total · 20×', budget: '$4,321,000 available · $721,000 left after order',
      breakdown: 'Standard capacity · no surcharge', affordable: true,
    });
  });
  it('shows the shortfall and includes overtime in affordability', () => {
    const summary = batchCostSummary({ totalCost: 4600, baseCost: 3600, surcharge: 1000 }, 20, 4000);
    expect(summary.total).toBe('$4,600,000 total · 20×');
    expect(summary.budget).toBe('$4,000,000 available · Need $600,000 more');
    expect(summary.breakdown).toBe('$3,600,000 base + $1,000,000 capacity surcharge');
    expect(summary.affordable).toBe(false);
  });
  it('accepts an exactly sufficient reserved budget', () => {
    expect(batchCostSummary({ totalCost: 240, baseCost: 240, surcharge: 0 }, 20, 240).budget)
      .toBe('$240,000 available · $0 left after order');
  });
});
