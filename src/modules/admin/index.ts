import { and, eq, isNull, sql } from 'drizzle-orm';
import { Router } from 'express';

import { db } from '../../db/client.ts';
import { cars, fines, rentals, users, verifications, withdrawals } from '../../db/schema.ts';
import { currentUser, requireAdmin } from '../../lib/session.ts';
import { ownerEarning } from '../rentals/pricing.ts';
import { adminSettingsRoutes } from '../settings/routes.ts';
import { actionRoutes, recordAction } from './audit.ts';
import { adminCarRoutes } from './cars.ts';
import { adminChargerRoutes } from './chargers.ts';
import { adminFineRoutes, finesToSettle } from './fines.ts';
import { adminRentalRoutes } from './rentals.ts';
import { reviewRoutes } from './reviews.ts';
import { adminTaxiRoutes, previewTaxi } from './taxi.ts';
import { adminUserRoutes } from './users.ts';

const noCancelRequest = sql`${rentals.cancelRequest} is distinct from 'pending'`;

export const adminRoutes = Router();
adminRoutes.use(requireAdmin);
adminRoutes.post('/taxi/preview', previewTaxi);
adminRoutes.use(recordAction);
adminRoutes.use('/taxi', adminTaxiRoutes);
adminRoutes.use('/fines', adminFineRoutes);
adminRoutes.use('/cars', adminCarRoutes);
adminRoutes.use('/rentals', adminRentalRoutes);
adminRoutes.use('/users', adminUserRoutes);
adminRoutes.use('/chargers', adminChargerRoutes);
adminRoutes.use('/settings', adminSettingsRoutes);
adminRoutes.use('/actions', actionRoutes);
adminRoutes.use(reviewRoutes);

adminRoutes.get('/stats', async (_req, res) => {
  const { id } = currentUser(res);
  const [
    checks,
    listings,
    payouts,
    people,
    liveCars,
    out,
    myRequests,
    cancellations,
    finished,
    unsettledFines,
  ] = await Promise.all([
    db.$count(verifications, eq(verifications.status, 'pending')),
    db.$count(cars, and(eq(cars.status, 'pending'), isNull(cars.deletedAt))),
    db.$count(withdrawals, eq(withdrawals.status, 'pending')),
    db.$count(users, and(eq(users.role, 'user'), isNull(users.deletedAt))),
    db.$count(cars, and(eq(cars.status, 'approved'), eq(cars.paused, false))),
    db.$count(rentals, eq(rentals.status, 'active')),
    db
      .select({ id: rentals.id })
      .from(rentals)
      .innerJoin(cars, eq(cars.id, rentals.carId))
      .where(and(eq(cars.ownerId, id), eq(rentals.status, 'pending'), noCancelRequest)),
    db.$count(rentals, eq(rentals.cancelRequest, 'pending')),
    db
      .select({ total: rentals.total, percent: rentals.commissionPercent, owner: users.role })
      .from(rentals)
      .innerJoin(cars, eq(cars.id, rentals.carId))
      .innerJoin(users, eq(users.id, cars.ownerId))
      .where(eq(rentals.status, 'completed')),
    db.$count(fines, finesToSettle()),
  ]);
  let commission = 0;
  let companyIncome = 0;
  for (const { total, percent, owner } of finished) {
    if (owner === 'admin') companyIncome += total;
    else commission += total - ownerEarning(total, percent);
  }
  res.json({
    waiting: {
      verifications: checks,
      listings,
      withdrawals: payouts,
      rentals: myRequests.length,
      cancellations,
      fines: unsettledFines,
    },
    users: people,
    liveCars,
    activeRentals: out,
    completedRentals: finished.length,
    commission,
    companyIncome,
  });
});
