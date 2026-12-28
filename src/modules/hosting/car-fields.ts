import { z } from 'zod';

const plate = z
  .string()
  .transform((value) => value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
  .pipe(z.string().regex(/^([A-Z]{2}\d{3}[A-Z]{2}|[A-Z]{3}\d{3})$/))
  .transform((value) =>
    value.replace(/^([A-Z]+)(\d{3})([A-Z]*)$/, (_, a, b, c) => [a, b, c].filter(Boolean).join('-')),
  );

export const carFields = {
  brand: z.string().trim().min(2).max(40),
  model: z.string().trim().min(1).max(60),
  year: z
    .number()
    .int()
    .min(1990)
    .refine((year) => year <= new Date().getFullYear() + 1),
  plate,
  fuel: z.enum(['electric', 'hybrid']),
  seats: z.number().int().min(1).max(9),
  rangeKm: z.number().int().min(50).max(1500),
  pricePerDay: z.number().int().min(1).max(100_000),
};
