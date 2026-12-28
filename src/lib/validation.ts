import { z } from 'zod';

export const idParams = z.object({ id: z.uuid() });
export const nameSchema = z.string().trim().min(2).max(80);
export const phoneSchema = z.string().regex(/^5\d{8}$/);
export const passwordSchema = z.string().min(8).max(200);
export const reviewSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(500).optional(),
});
