import { and, desc, eq, sql } from 'drizzle-orm';
import { Router } from 'express';

import { db } from '../db/client.ts';
import { cars } from '../db/schema.ts';
import { notFound } from '../lib/errors.ts';
import { fileUrls } from '../lib/files.ts';
import { optionalUser } from '../lib/session.ts';
import { idParams } from '../lib/validation.ts';

export type CarRow = typeof cars.$inferSelect;

export function carDto(car: CarRow, viewerId?: string, { withPlate = false } = {}) {
  const photos = fileUrls(car.photos);
  return {
    id: car.id,
    brand: car.brand,
    model: car.model,
    year: car.year,
    imageUrl: photos.front,
    photos,
    isPhoto: car.isPhoto,
    isMine: car.ownerId === viewerId,
    fuel: car.fuel,
    categories: car.categories,
    pricePerDay: car.pricePerDay,
    rangeKm: car.rangeKm,
    acceleration: car.acceleration ?? undefined,
    horsepower: car.horsepower ?? undefined,
    seats: car.seats,
    plate: withPlate ? car.plate : undefined,
    featured: car.featured,
    features: car.features,
    description: car.description,
    place: (viewerId && car.place) || undefined,
    pickupIds: (!car.place && car.pickupIds) || undefined,
  };
}

const live = and(eq(cars.status, 'approved'), eq(cars.paused, false));

export const carRoutes = Router();

carRoutes.get('/', async (_req, res) => {
  const rows = await db
    .select()
    .from(cars)
    .where(live)
    .orderBy(desc(cars.featured), sql`${cars.featuredAt} desc nulls last`, desc(cars.createdAt), cars.id);
  res.json(rows.map((car) => carDto(car, optionalUser(res)?.id)));
});

carRoutes.get('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const [car] = await db
    .select()
    .from(cars)
    .where(and(eq(cars.id, id), live));
  if (!car) throw notFound();
  res.json(carDto(car, optionalUser(res)?.id));
});
