import { and, desc, eq, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { cars, rentalEnum, rentals, users } from '../../db/schema.ts';
import { notFound } from '../../lib/errors.ts';
import { fileUrls } from '../../lib/files.ts';
import { currentUser } from '../../lib/session.ts';
import { idParams } from '../../lib/validation.ts';
import { setAutoPay } from '../driver/rent.ts';
import { ownerEarning } from '../rentals/pricing.ts';
import { announceRental, extrasOf, pickupOf } from '../rentals/routes.ts';
import { answerCancel, cancelByAdmin, completeByAdmin, setPaid } from '../rentals/service.ts';
import { contains, hasPhone, listQuery, PAGE_SIZE, person } from './shared.ts';

const CANCEL_REQUESTED = 'cancelRequested';
const owner = alias(users, 'owner');

const selectRentals = () =>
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
    .innerJoin(owner, eq(owner.id, cars.ownerId));

const rentalDto = (row: Awaited<ReturnType<typeof selectRentals>>[number], adminId: string) => {
  const { rental, car, ownerRole, ...people } = row;
  const isCompany = ownerRole === 'admin';
  return {
    ...rental,
    extras: extrasOf(rental),
    pickup: pickupOf(rental),
    ...people,
    isCompany,
    car: { ...car, photos: fileUrls(car.photos) },
    commission: isCompany ? 0 : rental.total - ownerEarning(rental.total, rental.commissionPercent),
    pickupPhotos: fileUrls(rental.pickupPhotos ?? {}),
    returnPhotos: fileUrls(rental.returnPhotos ?? {}),
    canAnswer:
      rental.status === 'pending' && rental.cancelRequest !== 'pending' && people.owner.id === adminId,
  };
};

export const adminRentalRoutes = Router();

adminRentalRoutes.get('/', async (req, res) => {
  const { q, page, status, carId, userId } = listQuery
    .extend({
      status: z.enum([...rentalEnum.enumValues, CANCEL_REQUESTED]).optional(),
      carId: z.uuid().optional(),
      userId: z.uuid().optional(),
    })
    .parse(req.query);
  const carName = sql`${cars.brand} || ' ' || ${cars.model} || ' ' || ${cars.plate}`;
  const where = and(
    status === CANCEL_REQUESTED ? eq(rentals.cancelRequest, 'pending') : status && eq(rentals.status, status),
    carId ? eq(rentals.carId, carId) : undefined,
    userId ? or(eq(rentals.renterId, userId), eq(cars.ownerId, userId)) : undefined,
    q
      ? or(
          contains(carName, q),
          contains(users.name, q),
          hasPhone(users.phone, q),
          contains(owner.name, q),
          hasPhone(owner.phone, q),
        )
      : undefined,
  );
  const [all, rows] = await Promise.all([
    db
      .select({ id: rentals.id })
      .from(rentals)
      .innerJoin(cars, eq(cars.id, rentals.carId))
      .innerJoin(users, eq(users.id, rentals.renterId))
      .innerJoin(owner, eq(owner.id, cars.ownerId))
      .where(where),
    selectRentals()
      .where(where)
      .orderBy(desc(rentals.createdAt), rentals.id)
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);
  const { id } = currentUser(res);
  res.json({ total: all.length, pageSize: PAGE_SIZE, items: rows.map((row) => rentalDto(row, id)) });
});

adminRentalRoutes.get('/:id', async (req, res) => {
  const [row] = await selectRentals().where(eq(rentals.id, idParams.parse(req.params).id));
  if (!row) throw notFound();
  res.json(rentalDto(row, currentUser(res).id));
});

adminRentalRoutes.post('/:id/cancellation', async (req, res) => {
  const { status } = z.object({ status: z.enum(['approved', 'rejected']) }).parse(req.body);
  await announceRental(await answerCancel(idParams.parse(req.params).id, status));
  res.status(204).end();
});

adminRentalRoutes.post('/:id/cancel', async (req, res) => {
  await announceRental(await cancelByAdmin(idParams.parse(req.params).id));
  res.status(204).end();
});

adminRentalRoutes.post('/:id/complete', async (req, res) => {
  await announceRental(await completeByAdmin(idParams.parse(req.params).id));
  res.status(204).end();
});

adminRentalRoutes.post('/:id/auto-pay', async (req, res) => {
  const { autoPay } = z.object({ autoPay: z.boolean() }).parse(req.body);
  await announceRental(await setAutoPay(idParams.parse(req.params).id, autoPay));
  res.status(204).end();
});

adminRentalRoutes.post('/:id/paid', async (req, res) => {
  const { paid } = z.object({ paid: z.boolean() }).parse(req.body);
  await announceRental(await setPaid(idParams.parse(req.params).id, paid));
  res.status(204).end();
});
