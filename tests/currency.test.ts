import { describe, expect, it } from 'vitest';
import { compactUSD, exactUSD, presentIndustryText } from '@/product/currency';

describe('fictional point-to-USD presentation', () => {
  it('formats normal and large point amounts exactly', () => {
    expect(exactUSD(1)).toBe('$1,000');
    expect(exactUSD(1_234)).toBe('$1,234,000');
    expect(exactUSD(1.25)).toBe('$1,250');
  });

  it('uses compact notation only for HUD-scale values', () => {
    expect(compactUSD(0)).toBe('$0');
    expect(compactUSD(1)).toBe('$1K');
    expect(compactUSD(1_200)).toBe('$1.2M');
  });

  it('keeps negative finite values signed', () => {
    expect(exactUSD(-2)).toBe('-$2,000');
    expect(compactUSD(-1_200)).toBe('-$1.2M');
  });

  it('guards non-finite inputs as zero', () => {
    expect(exactUSD(Number.NaN)).toBe('$0');
    expect(exactUSD(Number.POSITIVE_INFINITY)).toBe('$0');
    expect(compactUSD(Number.NEGATIVE_INFINITY)).toBe('$0');
  });

  it('translates legacy simulation price wording only at presentation', () => {
    expect(presentIndustryText('Requires 180 industry.')).toBe('Requires $180,000 budget.');
    expect(presentIndustryText('Mobilization requires 180 industry.')).toBe('Mobilization requires $180,000 budget.');
    expect(presentIndustryText('20 industry works deployed.')).toBe('20 industry works deployed.');
    expect(presentIndustryText('Insufficient manpower or industry supplies.')).toBe('Insufficient manpower or budgeted supplies.');
    expect(presentIndustryText('Industry works deployed.')).toBe('Industry works deployed.');
    expect(presentIndustryText('India (IND)')).toBe('India (IND)');
  });
});
