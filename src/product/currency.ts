/**
 * Fictional game-price presentation only. Simulation and economy values remain
 * internal industry points; one point is shown to players as $1,000 USD.
 */
const POINT_VALUE_USD = 1_000;

const safeDollars = (points: number): number => {
  if (!Number.isFinite(points)) return 0;
  const dollars = points * POINT_VALUE_USD;
  return Number.isFinite(dollars) ? dollars : 0;
};

const exactFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: 2,
});

const compactFormatter = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', notation: 'compact', minimumFractionDigits: 0, maximumFractionDigits: 1,
});

/** Full purchase price for notices, cards, totals, and affordability text. */
export function exactUSD(points: number): string {
  return exactFormatter.format(safeDollars(points));
}

/** Compact HUD presentation, e.g. 1,200 points → "$1.2M". */
export function compactUSD(points: number): string {
  return compactFormatter.format(safeDollars(points));
}

/**
 * Converts the known legacy simulation cost/reason strings at the UI boundary
 * without changing the simulation contract, physical works terminology, or the
 * IND nation identifier. Unknown copy is intentionally left untouched.
 */
export function presentIndustryText(text: string): string {
  return text
    .replace(/^(Requires |Mobilization requires )(\d+(?:\.\d+)?) industry\.$/i, (_, prefix: string, value: string) => `${prefix}${exactUSD(Number(value))} budget.`)
    .replace(/insufficient manpower or industry supplies/gi, match => `${match[0] === 'I' ? 'I' : 'i'}nsufficient manpower or budgeted supplies`);
}
