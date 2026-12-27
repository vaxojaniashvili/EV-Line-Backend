import { desc, eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { cars, rentals } from '../../db/schema.ts';
import { acceptPhotos, pickPhotos, readUpload, withSavedPhotos } from '../../lib/files.ts';
import { currentUser, requireUser } from '../../lib/session.ts';
import { idParams } from '../../lib/validation.ts';
import { carDto } from '../cars.ts';
import { EXTRA_IDS, MAX_DAYS, PICKUP_IDS } from './pricing.ts';
import * as service from './service.ts';

const INSPECTION_SLOTS = ['front', 'back', 'left', 'right', 'dashboard'];

const newRentalSchema = z.object({
  carId: z.uuid(),
  startOffset: z.number().int().min(0).max(30),
  days: z.number().int().min(1).max(MAX_DAYS),
  extras: z.array(z.enum(EXTRA_IDS)).transform((list) => [...new Set(list)]),
  pickupId: z.enum(PICKUP_IDS).optional(),
});

/** Same field names as the app's `Rental`, with times in milliseconds. */
const rentalDto = (rental: service.Rental) => ({
  id: rental.id,
  carId: rental.carId,
  status: rental.status,
  startsAt: rental.startsAt.getTime(),
  endsAt: rental.endsAt.getTime(),
  days: rental.days,
  extras: rental.extras,
  total: rental.total,
  dailyRate: rental.dailyRate,
  pickupId: rental.pickupId,
  place: rental.place ?? undefined,
  locked: rental.locked,
  pickedUpAt: rental.pickedUpAt?.getTime() ?? null,
  returnedAt: rental.returnedAt?.getTime() ?? null,
});

export const rentalRoutes = Router();
rentalRoutes.use(requireUser);

/** Newest first. The car comes along because it may no longer be in the public list. */
rentalRoutes.get('/', async (_req, res) => {
  const { id } = currentUser(res);
  const rows = await db
    .select({ rental: rentals, car: cars })
    .from(rentals)
    .innerJoin(cars, eq(cars.id, rentals.carId))
    .where(eq(rentals.renterId, id))
    .orderBy(desc(rentals.createdAt));
  res.json(rows.map(({ rental, car }) => ({ ...rentalDto(rental), car: carDto(car, id) })));
});

rentalRoutes.post('/', async (req, res) => {
  const rental = await service.createRental(currentUser(res).id, newRentalSchema.parse(req.body));
  res.status(201).json(rentalDto(rental));
});

rentalRoutes.post('/:id/cancel', async (req, res) => {
  res.json(rentalDto(await service.cancelRental(idParams.parse(req.params).id, currentUser(res).id)));
});

rentalRoutes.post('/:id/extend', async (req, res) => {
  res.json(rentalDto(await service.extendRental(idParams.parse(req.params).id, currentUser(res).id)));
});

rentalRoutes.put('/:id/lock', async (req, res) => {
  const { locked } = z.object({ locked: z.boolean() }).parse(req.body);
  res.json(rentalDto(await service.setLocked(idParams.parse(req.params).id, currentUser(res).id, locked)));
});

/** The five photos are what starts and ends a rental. */
rentalRoutes.post('/:id/inspections/:stage', acceptPhotos(INSPECTION_SLOTS), async (req, res) => {
  const { id, stage } = idParams.extend({ stage: z.enum(['pickup', 'return']) }).parse(req.params);
  const user = currentUser(res);
  const photos = pickPhotos(readUpload(req).photos, INSPECTION_SLOTS);
  await service.assertCanInspect(id, user.id, stage);
  const rental = await withSavedPhotos(user.id, photos, true, (ids) =>
    stage === 'pickup' ? service.pickUp(id, user.id, ids) : service.returnCar(id, ids),
  );
  res.json(rentalDto(rental));
});
