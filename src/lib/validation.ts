import { z } from 'zod';

export const idParams = z.object({ id: z.uuid() });
export const phoneSchema = z.string().regex(/^5\d{8}$/);
export const passwordSchema = z.string().min(6).max(200);
/** An admin's answer. The person sees `reason` when it is a rejection. */
export const reviewSchema = z.object({
  status: z.enum(['approved', 'rejected']),
  reason: z.string().trim().max(500).optional(),
});
