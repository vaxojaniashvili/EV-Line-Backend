import { ilike, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { z } from 'zod';

import { users } from '../../db/schema.ts';
import { ApiError } from '../../lib/errors.ts';

export const person = { id: users.id, name: users.name, phone: users.phone };

export const PAGE_SIZE = 20;
/** Every list of the panel can be searched and has pages. */
export const listQuery = z.object({
  q: z.string().trim().max(80).default(''),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

/** % and _ have a meaning in LIKE, so they are escaped. */
export const contains = (column: AnyPgColumn | SQL, text: string) =>
  ilike(column as AnyPgColumn, `%${text.replace(/[\\%_]/g, '\\$&')}%`);
/** Phones are stored without spaces, but people type and paste them with spaces. */
export const hasPhone = (column: AnyPgColumn, text: string) => contains(column, text.replace(/\s/g, ''));

export const alreadyReviewed = () => new ApiError(409, 'already-reviewed');
