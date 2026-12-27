/** The same rules as in the app (`features/booking/pricing.ts`), but this result is the one that counts. */
const EXTRAS = { insurance: 25, childSeat: 10, delivery: 5 } as const;

export type ExtraId = keyof typeof EXTRAS;
export const EXTRA_IDS = Object.keys(EXTRAS) as ExtraId[];
export const MAX_DAYS = 30;
export const PICKUP_IDS = ['vake', 'airport', 'batumi'] as const;
export const OWNER_PLACE = 'owner';

const discountPercent = (days: number) => (days >= 14 ? 15 : days >= 7 ? 10 : 0);

export function calculatePrice(pricePerDay: number, days: number, extras: ExtraId[]) {
  const rent = pricePerDay * days;
  const discount = Math.round((rent * discountPercent(days)) / 100);
  const extrasPerDay = extras.reduce((sum, id) => sum + EXTRAS[id], 0);
  return { total: rent - discount + extrasPerDay * days, dailyRate: pricePerDay + extrasPerDay };
}

export const ownerEarning = (total: number, commissionPercent: number) =>
  total - Math.round((total * commissionPercent) / 100);
