import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { cars, reviewEnum, users, verifications, withdrawalEnum, withdrawals } from '../../db/schema.ts';
import { fileUrls } from '../../lib/files.ts';
import { live } from '../../lib/live.ts';
import { idParams, reviewSchema } from '../../lib/validation.ts';
import { alreadyReviewed, contains, hasPhone, listQuery, PAGE_SIZE, person } from './shared.ts';

/** Only waiting items can be approved. An approval can be taken back later, with a reason. */
const reviewable = (status: 'approved' | 'rejected') =>
  status === 'approved' ? (['pending'] as const) : (['pending', 'approved'] as const);

const search = (q: string) => (q ? or(contains(users.name, q), hasPhone(users.phone, q)) : undefined);

export const reviewRoutes = Router();

/** The waiting list starts with the oldest, so nobody waits forever. The others start with the newest. */
reviewRoutes.get('/verifications', async (req, res) => {
  const { q, page, status } = listQuery
    .extend({ status: z.enum(reviewEnum.enumValues).default('pending') })
    .parse(req.query);
  const where = and(eq(verifications.status, status), search(q));
  const from = () => eq(users.id, verifications.userId);
  const [all, rows] = await Promise.all([
    db.select({ id: users.id }).from(verifications).innerJoin(users, from()).where(where),
    db
      .select({ check: verifications, user: person })
      .from(verifications)
      .innerJoin(users, from())
      .where(where)
      .orderBy(status === 'pending' ? verifications.submittedAt : desc(verifications.submittedAt))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);
  res.json({
    total: all.length,
    pageSize: PAGE_SIZE,
    items: rows.map(({ check, user }) => ({ ...check, user, photos: fileUrls(check.photos) })),
  });
});

/** `:id` is the user's id. */
reviewRoutes.post('/verifications/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { status, reason } = reviewSchema.parse(req.body);
  const rows = await db
    .update(verifications)
    .set({ status, reason: status === 'rejected' ? reason : null, reviewedAt: new Date() })
    .where(and(eq(verifications.userId, id), inArray(verifications.status, reviewable(status))))
    .returning();
  if (!rows.length) throw alreadyReviewed();
  live.tell(id, 'me');
  live.tellAdmins();
  res.status(204).end();
});

/** Taking an approval back removes the car from the app, and the owner can correct it. */
reviewRoutes.post('/listings/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { status, reason } = reviewSchema.parse(req.body);
  const [car] = await db
    .update(cars)
    .set({ status, rejectReason: status === 'rejected' ? reason : null })
    .where(and(eq(cars.id, id), inArray(cars.status, reviewable(status))))
    .returning();
  if (!car) throw alreadyReviewed();
  live.tell(car.ownerId, 'listings');
  live.tellEveryone('cars');
  live.tellAdmins();
  res.status(204).end();
});

reviewRoutes.get('/withdrawals', async (req, res) => {
  const { q, page, status } = listQuery
    .extend({ status: z.enum(withdrawalEnum.enumValues).optional() })
    .parse(req.query);
  const where = and(status && eq(withdrawals.status, status), search(q));
  const [all, rows] = await Promise.all([
    db
      .select({ amount: withdrawals.amount })
      .from(withdrawals)
      .innerJoin(users, eq(users.id, withdrawals.userId))
      .where(where),
    db
      .select({ withdrawal: withdrawals, user: person })
      .from(withdrawals)
      .innerJoin(users, eq(users.id, withdrawals.userId))
      .where(where)
      .orderBy(status === 'pending' ? withdrawals.createdAt : desc(withdrawals.createdAt))
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);
  res.json({
    total: all.length,
    pageSize: PAGE_SIZE,
    items: rows.map(({ withdrawal, user }) => ({ ...withdrawal, user })),
  });
});

/** `paid` after the bank transfer is made by hand. `rejected` gives the money back to the balance. */
reviewRoutes.post('/withdrawals/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { status } = z.object({ status: z.enum(['paid', 'rejected']) }).parse(req.body);
  const [row] = await db
    .update(withdrawals)
    .set({ status, reviewedAt: new Date() })
    .where(and(eq(withdrawals.id, id), eq(withdrawals.status, 'pending')))
    .returning();
  if (!row) throw alreadyReviewed();
  live.tell(row.userId, 'balance');
  live.tellAdmins();
  res.status(204).end();
});
