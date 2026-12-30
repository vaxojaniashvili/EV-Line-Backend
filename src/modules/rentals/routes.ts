import { desc, eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { cars, rentals } from '../../db/schema.ts';
import { acceptPhotos, pickPhotos, readUpload, withSavedPhotos } from '../../lib/files.ts';
import { live } from '../../lib/live.ts';
import { currentUser, requireUser } from '../../lib/session.ts';
import { idParams } from '../../lib/validation.ts';
import { carDto } from '../cars.ts';
import { DEFAULT_SETTINGS } from '../settings/defaults.ts';
import { nextDayPrice } from './pricing.ts';
import * as service from './service.ts';

const INSPECTION_SLOTS = ['front', 'back', 'left', 'right', 'dashboard'];

const newRentalSchema = z.object({
  carId: z.uuid(),
  startOffset: z.number().int().min(0).max(365),
  days: z.number().int().min(1).max(365),
  extras: z
    .array(z.string().max(40))
    .max(20)
    .transform((list) => [...new Set(list)]),
  pickupId: z.string().max(40).optional(),
  deliveryAddress: z.string().trim().max(200).optional(),
  total: z.number().int(),
});

const same = (text: string) => ({ ka: text, en: text, ru: text });
export const extrasOf = ({ priceTerms, extras }: service.Rental) =>
  extras.map(
    (id) =>
      priceTerms?.extras.find((extra) => extra.id === id)?.name ??
      DEFAULT_SETTINGS.extras.find((extra) => extra.id === id)?.name ??
      same(id),
  );
export const pickupOf = ({ pickup, pickupId }: service.Rental) =>
  pickup ?? DEFAULT_SETTINGS.pickupPoints.find(({ id }) => id === pickupId) ?? null;

const rentalDto = (rental: service.Rental) => ({
  id: rental.id,
  carId: rental.carId,
  status: rental.status,
  startsAt: rental.startsAt.getTime(),
  endsAt: rental.endsAt.getTime(),
  days: rental.days,
  extras: extrasOf(rental),
  total: rental.total,
  nextDayPrice: nextDayPrice(rental),
  deliveryAddress: rental.deliveryAddress,
  pickup: pickupOf(rental),
  place: rental.place ?? undefined,
  locked: rental.locked,
  pickedUpAt: rental.pickedUpAt?.getTime() ?? null,
  returnedAt: rental.returnedAt?.getTime() ?? null,
  cancelRequest: rental.cancelRequest,
});

export async function announceRental({ renterId, carId }: service.Rental) {
  const [car] = await db.select({ ownerId: cars.ownerId }).from(cars).where(eq(cars.id, carId));
  live.tell(renterId, 'rentals', 'balance');
  if (car) live.tell(car.ownerId, 'requests', 'balance');
  live.tellAdmins();
}

export const rentalRoutes = Router();
rentalRoutes.use(requireUser);

rentalRoutes.get('/', async (_req, res) => {
  const { id } = currentUser(res);
  const rows = await db
    .select({ rental: rentals, car: cars })
    .from(rentals)
    .innerJoin(cars, eq(cars.id, rentals.carId))
    .where(eq(rentals.renterId, id))
    .orderBy(desc(rentals.createdAt));
  res.json(
    rows.map(({ rental, car }) => ({ ...rentalDto(rental), car: carDto(car, id, { withPlate: true }) })),
  );
});

rentalRoutes.post('/', async (req, res) => {
  const rental = await service.createRental(currentUser(res).id, newRentalSchema.parse(req.body));
  await announceRental(rental);
  res.status(201).json(rentalDto(rental));
});

rentalRoutes.post('/:id/cancel', async (req, res) => {
  const rental = await service.cancelByRenter(idParams.parse(req.params).id, currentUser(res).id);
  await announceRental(rental);
  res.json(rentalDto(rental));
});

rentalRoutes.post('/:id/extend', async (req, res) => {
  const rental = await service.extendRental(idParams.parse(req.params).id, currentUser(res).id);
  await announceRental(rental);
  res.json(rentalDto(rental));
});

rentalRoutes.put('/:id/lock', async (req, res) => {
  const { locked } = z.object({ locked: z.boolean() }).parse(req.body);
  const rental = await service.setLocked(idParams.parse(req.params).id, currentUser(res).id, locked);
  await announceRental(rental);
  res.json(rentalDto(rental));
});

rentalRoutes.post('/:id/inspections/:stage', acceptPhotos(INSPECTION_SLOTS), async (req, res) => {
  const { id, stage } = idParams.extend({ stage: z.enum(['pickup', 'return']) }).parse(req.params);
  const user = currentUser(res);
  const photos = pickPhotos(readUpload(req).photos, INSPECTION_SLOTS);
  await service.assertCanInspect(id, user.id, stage);
  const rental = await withSavedPhotos(user.id, photos, true, (ids) =>
    stage === 'pickup' ? service.pickUp(id, user.id, ids) : service.returnCar(id, ids),
  );
  await announceRental(rental);
  res.json(rentalDto(rental));
});
