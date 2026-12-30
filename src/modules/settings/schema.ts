import { z } from 'zod';

export const ICONS = [
  'shield-checkmark',
  'happy',
  'location',
  'diamond',
  'car-sport',
  'flash',
  'people',
  'briefcase',
  'bus',
  'wifi',
  'snow',
  'sunny',
  'star',
  'bicycle',
  'paw',
  'leaf',
  'navigate',
  'camera',
  'musical-notes',
  'build',
] as const;

const FIXED_CATEGORIES = ['all', 'electric', 'suv', 'sedan', 'other'];

const filled = (max: number) => {
  const text = z.string().trim().min(1).max(max);
  return z.object({ ka: text, en: text, ru: text });
};
const optional = (max: number) => {
  const text = z.string().trim().max(max);
  return z
    .object({ ka: text, en: text, ru: text })
    .refine(({ ka, en, ru }) => Boolean(ka) === Boolean(en) && Boolean(en) === Boolean(ru));
};
const id = z.string().regex(/^[a-zA-Z0-9-]{1,40}$/);
const percent = z.number().int().min(0).max(90);
const uniqueBy =
  <T>(key: (item: T) => unknown) =>
  (list: T[]) =>
    new Set(list.map(key)).size === list.length;
const uniqueIds = uniqueBy(({ id }: { id: string }) => id);
const position = {
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
};

export const settingsSchema = z.object({
  support: z.object({
    phone: z.string().regex(/^(\+?\d{3,15})?$/),
    email: z.union([z.literal(''), z.email().max(120)]),
    hours: optional(40),
    callNote: optional(60),
    emailNote: optional(60),
  }),
  faq: z.array(z.object({ question: filled(200), answer: filled(2000) })).max(40),
  pickupPoints: z
    .array(
      z.object({
        id: id.refine((value) => value !== 'owner'),
        name: filled(80),
        address: filled(160),
        position: z.object(position).nullable(),
      }),
    )
    .max(50)
    .refine(uniqueIds),
  extras: z
    .array(
      z.object({
        id,
        icon: z.enum(ICONS),
        name: filled(60),
        note: optional(400),
        pricePerDay: z.number().int().min(0).max(1000),
        active: z.boolean(),
        needsAddress: z.boolean(),
      }),
    )
    .max(20)
    .refine(uniqueIds),
  discounts: z
    .array(z.object({ days: z.number().int().min(2).max(365), percent }))
    .max(10)
    .refine(uniqueBy(({ days }: { days: number }) => days)),
  booking: z.object({
    maxDays: z.number().int().min(1).max(365),
    startWithinDays: z.number().int().min(1).max(365),
  }),
  commissionPercent: percent,
  minWithdrawal: z.number().int().min(1).max(10_000),
  carPrice: z
    .object({ min: z.number().int().min(1).max(100_000), max: z.number().int().min(1).max(100_000) })
    .refine(({ min, max }) => min <= max),
  renter: z.object({
    minAge: z.number().int().min(18).max(80),
    minExperience: z.number().int().min(0).max(30),
  }),
  categories: z
    .array(
      z.object({
        id: id.refine((value) => !FIXED_CATEGORIES.includes(value)),
        icon: z.enum(ICONS),
        name: filled(40),
      }),
    )
    .max(20)
    .refine(uniqueIds),
  features: z
    .array(z.object({ id, name: filled(60) }))
    .max(60)
    .refine(uniqueIds),
  map: z.object({ ...position, city: filled(60) }),
  fastChargerKw: z.number().int().min(1).max(1000),
  announcement: optional(300),
  promo: z.object({ title: filled(80), text: filled(160) }),
  terms: optional(40_000),
  privacy: optional(40_000),
  rejectReasons: z.object({
    cars: z.array(filled(200)).max(20),
    documents: z.array(filled(200)).max(20),
  }),
});

export type Settings = z.infer<typeof settingsSchema>;
