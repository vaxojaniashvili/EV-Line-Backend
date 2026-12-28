import type { PriceTerms } from '../../db/schema.ts';

export const OWNER_PLACE = 'owner';

const percentFor = (discounts: PriceTerms['discounts'], days: number) =>
  Math.max(0, ...discounts.filter((step) => days >= step.days).map(({ percent }) => percent));

export function calculatePrice({ pricePerDay, extras, discounts }: PriceTerms, days: number) {
  const rent = pricePerDay * days;
  const discount = Math.round((rent * percentFor(discounts, days)) / 100);
  const extrasPerDay = extras.reduce((sum, extra) => sum + extra.pricePerDay, 0);
  return { total: rent - discount + extrasPerDay * days, dailyRate: pricePerDay + extrasPerDay };
}

type Booked = { days: number; dailyRate: number; priceTerms: PriceTerms | null };
export function nextDayPrice({ days, dailyRate, priceTerms }: Booked) {
  if (!priceTerms) return dailyRate;
  return Math.max(0, calculatePrice(priceTerms, days + 1).total - calculatePrice(priceTerms, days).total);
}

export const ownerEarning = (total: number, commissionPercent: number) =>
  total - Math.round((total * commissionPercent) / 100);
