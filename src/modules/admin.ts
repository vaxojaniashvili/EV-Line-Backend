import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../db/client.ts';
import { cars, rentalEnum, rentals, users, verifications, withdrawals } from '../db/schema.ts';
import { ApiError } from '../lib/errors.ts';
import { fileUrls } from '../lib/files.ts';
import { currentUser, requireAdmin } from '../lib/session.ts';
import { idParams, reviewSchema } from '../lib/validation.ts';
import { ownerEarning } from './rentals/pricing.ts';

const person = { id: users.id, name: users.name, phone: users.phone };
const reviewFilter = z.object({ status: z.enum(['pending', 'approved', 'rejected']).default('pending') });
const withdrawalFilter = z.object({ status: z.enum(['pending', 'paid', 'rejected']).default('pending') });
const alreadyReviewed = () => new ApiError(409, 'already-reviewed');

const PAGE_SIZE = 30;
const page = z.coerce.number().int().min(1).max(100_000).default(1);

/** Lists are oldest first, so nobody waits forever. Only waiting items can be decided. */
export const adminRoutes = Router();
adminRoutes.use(requireAdmin);

/** What waits for a decision, and the main numbers. */
adminRoutes.get('/stats', async (_req, res) => {
  const { id } = currentUser(res);
  const [checks, listings, payouts, people, liveCars, out, myRequests, finished] = await Promise.all([
    db.$count(verifications, eq(verifications.status, 'pending')),
    db.$count(cars, eq(cars.status, 'pending')),
    db.$count(withdrawals, eq(withdrawals.status, 'pending')),
    db.$count(users, eq(users.role, 'user')),
    db.$count(cars, and(eq(cars.status, 'approved'), eq(cars.paused, false))),
    db.$count(rentals, eq(rentals.status, 'active')),
    db
      .select({ id: rentals.id })
      .from(rentals)
      .innerJoin(cars, eq(cars.id, rentals.carId))
      .where(and(eq(cars.ownerId, id), eq(rentals.status, 'pending'))),
    db
      .select({ total: rentals.total, percent: rentals.commissionPercent, owner: users.role })
      .from(rentals)
      .innerJoin(cars, eq(cars.id, rentals.carId))
      .innerJoin(users, eq(users.id, cars.ownerId))
      .where(eq(rentals.status, 'completed')),
  ]);
  let commission = 0;
  let companyIncome = 0;
  for (const { total, percent, owner } of finished) {
    if (owner === 'admin') companyIncome += total;
    else commission += total - ownerEarning(total, percent);
  }
  res.json({
    waiting: { verifications: checks, listings, withdrawals: payouts, rentals: myRequests.length },
    users: people,
    liveCars,
    activeRentals: out,
    completedRentals: finished.length,
    commission,
    companyIncome,
  });
});

/** All bookings, newest first. `canAnswer` marks waiting ones for the admin's own (company) cars. */
adminRoutes.get('/rentals', async (req, res) => {
  const query = z.object({ status: z.enum(rentalEnum.enumValues).optional(), page }).parse(req.query);
  const { id } = currentUser(res);
  const owner = alias(users, 'owner');
  const where = query.status && eq(rentals.status, query.status);
  const [total, rows] = await Promise.all([
    db.$count(rentals, where),
    db
      .select({
        rental: rentals,
        car: { id: cars.id, brand: cars.brand, model: cars.model, plate: cars.plate, photos: cars.photos },
        renter: person,
        owner: { id: owner.id, name: owner.name, phone: owner.phone },
        ownerRole: owner.role,
      })
      .from(rentals)
      .innerJoin(cars, eq(cars.id, rentals.carId))
      .innerJoin(users, eq(users.id, rentals.renterId))
      .innerJoin(owner, eq(owner.id, cars.ownerId))
      .where(where)
      .orderBy(desc(rentals.createdAt), rentals.id)
      .limit(PAGE_SIZE)
      .offset((query.page - 1) * PAGE_SIZE),
  ]);
  res.json({
    total,
    pageSize: PAGE_SIZE,
    items: rows.map(({ rental, car, ownerRole, ...people }) => ({
      ...rental,
      ...people,
      car: { ...car, photos: fileUrls(car.photos) },
      // The company takes no share from itself.
      commission:
        ownerRole === 'admin' ? 0 : rental.total - ownerEarning(rental.total, rental.commissionPercent),
      pickupPhotos: fileUrls(rental.pickupPhotos ?? {}),
      returnPhotos: fileUrls(rental.returnPhotos ?? {}),
      canAnswer: rental.status === 'pending' && people.owner.id === id,
    })),
  });
});

/** Newest first. `q` looks in the name and the phone. */
adminRoutes.get('/users', async (req, res) => {
  const query = z.object({ q: z.string().trim().max(80).default(''), page }).parse(req.query);
  // % and _ have a meaning in LIKE, so they are escaped.
  const text = `%${query.q.replace(/[\\%_]/g, '\\$&')}%`;
  const where = query.q ? or(ilike(users.name, text), ilike(users.phone, text)) : undefined;
  const [total, rows] = await Promise.all([
    db.$count(users, where),
    db
      .select({ ...person, role: users.role, createdAt: users.createdAt, verification: verifications.status })
      .from(users)
      .leftJoin(verifications, eq(verifications.userId, users.id))
      .where(where)
      .orderBy(desc(users.createdAt), users.id)
      .limit(PAGE_SIZE)
      .offset((query.page - 1) * PAGE_SIZE),
  ]);
  const ids = rows.map(({ id }) => id);
  const count = sql<number>`count(*)::int`;
  const [carCounts, rentalCounts] = ids.length
    ? await Promise.all([
        db
          .select({ id: cars.ownerId, count })
          .from(cars)
          .where(inArray(cars.ownerId, ids))
          .groupBy(cars.ownerId),
        db
          .select({ id: rentals.renterId, count })
          .from(rentals)
          .where(inArray(rentals.renterId, ids))
          .groupBy(rentals.renterId),
      ])
    : [[], []];
  const countOf = (list: { id: string; count: number }[], id: string) =>
    list.find((item) => item.id === id)?.count ?? 0;
  res.json({
    total,
    pageSize: PAGE_SIZE,
    items: rows.map((user) => ({
      ...user,
      verification: user.verification ?? 'none',
      cars: countOf(carCounts, user.id),
      rentals: countOf(rentalCounts, user.id),
    })),
  });
});

adminRoutes.get('/verifications', async (req, res) => {
  const { status } = reviewFilter.parse(req.query);
  const rows = await db
    .select({ check: verifications, user: person })
    .from(verifications)
    .innerJoin(users, eq(users.id, verifications.userId))
    .where(eq(verifications.status, status))
    .orderBy(verifications.submittedAt);
  res.json(rows.map(({ check, user }) => ({ ...check, user, photos: fileUrls(check.photos) })));
});

/** `:id` is the user's id. */
adminRoutes.post('/verifications/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { status, reason } = reviewSchema.parse(req.body);
  const rows = await db
    .update(verifications)
    .set({ status, reason: status === 'rejected' ? reason : null, reviewedAt: new Date() })
    .where(and(eq(verifications.userId, id), eq(verifications.status, 'pending')))
    .returning();
  if (!rows.length) throw alreadyReviewed();
  res.status(204).end();
});

adminRoutes.get('/listings', async (req, res) => {
  const { status } = reviewFilter.parse(req.query);
  const rows = await db
    .select({ car: cars, owner: person })
    .from(cars)
    .innerJoin(users, eq(users.id, cars.ownerId))
    .where(eq(cars.status, status))
    .orderBy(cars.createdAt);
  res.json(
    rows.map(({ car, owner }) => ({
      ...car,
      owner,
      photos: fileUrls(car.photos),
      documents: fileUrls(car.documents),
    })),
  );
});

adminRoutes.post('/listings/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { status, reason } = reviewSchema.parse(req.body);
  const rows = await db
    .update(cars)
    .set({ status, rejectReason: status === 'rejected' ? reason : null })
    .where(and(eq(cars.id, id), eq(cars.status, 'pending')))
    .returning();
  if (!rows.length) throw alreadyReviewed();
  res.status(204).end();
});

adminRoutes.get('/withdrawals', async (req, res) => {
  const { status } = withdrawalFilter.parse(req.query);
  const rows = await db
    .select({ withdrawal: withdrawals, user: person })
    .from(withdrawals)
    .innerJoin(users, eq(users.id, withdrawals.userId))
    .where(eq(withdrawals.status, status))
    .orderBy(withdrawals.createdAt);
  res.json(rows.map(({ withdrawal, user }) => ({ ...withdrawal, user })));
});

/** `paid` after the bank transfer is made by hand. `rejected` gives the money back to the balance. */
adminRoutes.post('/withdrawals/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { status } = z.object({ status: z.enum(['paid', 'rejected']) }).parse(req.body);
  const rows = await db
    .update(withdrawals)
    .set({ status, reviewedAt: new Date() })
    .where(and(eq(withdrawals.id, id), eq(withdrawals.status, 'pending')))
    .returning();
  if (!rows.length) throw alreadyReviewed();
  res.status(204).end();
});
