import { and, desc, eq, isNull, or, type SQL, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { cars, fuelEnum, rentals, reviewEnum, users } from '../../db/schema.ts';
import { ApiError, isUniqueViolation, notFound } from '../../lib/errors.ts';
import {
  acceptPhotos,
  deleteFiles,
  fileUrls,
  pickPhotos,
  readUpload,
  withSavedPhotos,
} from '../../lib/files.ts';
import { live } from '../../lib/live.ts';
import { currentUser } from '../../lib/session.ts';
import { idParams } from '../../lib/validation.ts';
import type { CarRow } from '../cars.ts';
import { carFields } from '../hosting/car-fields.ts';
import { readSettings } from '../settings/store.ts';
import { contains, hasPhone, listQuery, PAGE_SIZE, person } from './shared.ts';

const PHOTO_SLOTS = ['front', 'back', 'side', 'interior'];
const BUILT_IN = ['electric', 'suv', 'sedan'];

const optionalNumber = (schema: z.ZodNumber) => schema.nullish().transform((value) => value ?? null);
const carSchema = z
  .object({
    ...carFields,
    body: z.enum(['suv', 'sedan', 'other']),
    categories: z.array(z.string().max(40)).max(20),
    pickupIds: z.array(z.string().max(40)).max(50),
    place: z
      .object({
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        address: z.string().trim().min(3).max(120),
      })
      .nullable(),
    acceleration: optionalNumber(z.number().min(1).max(30)),
    horsepower: optionalNumber(z.number().int().min(20).max(2500)),
    features: z.array(z.string().max(40)).max(60),
    description: z.object({
      ka: z.string().trim().max(500),
      en: z.string().trim().max(500),
      ru: z.string().trim().max(500),
    }),
  })
  .transform(({ body, categories, ...rest }) => ({
    ...rest,
    categories: [
      ...(rest.fuel === 'electric' ? ['electric'] : []),
      ...(body === 'other' ? [] : [body]),
      ...categories,
    ],
  }));

async function readCar(data: unknown) {
  const { pickupIds, ...details } = carSchema.parse(data);
  const { features, categories, pickupPoints } = await readSettings();
  const known = (list: { id: string }[], ids: string[]) =>
    ids.filter((id) => list.some((item) => item.id === id));
  const points = known(pickupPoints, pickupIds);
  if (!details.place && !points.length) throw new ApiError(400, 'pickup-missing');
  return {
    ...details,
    features: known(features, details.features),
    categories: details.categories.filter(
      (id) => BUILT_IN.includes(id) || categories.some((category) => category.id === id),
    ),
    pickupIds: points.length && points.length < pickupPoints.length ? points : null,
  };
}

const plateTaken = (error: unknown) => {
  throw isUniqueViolation(error) ? new ApiError(409, 'plate-taken') : error;
};

function announce(car: CarRow) {
  live.tell(car.ownerId, 'listings');
  live.tellEveryone('cars');
  live.tellAdmins();
}

async function findCar(id: string) {
  const [car] = await db
    .select()
    .from(cars)
    .where(and(eq(cars.id, id), isNull(cars.deletedAt)));
  if (!car) throw notFound();
  return car;
}

const STATUSES = [...reviewEnum.enumValues, 'live', 'paused'] as const;
const byStatus: Record<(typeof STATUSES)[number], () => SQL | undefined> = {
  pending: () => eq(cars.status, 'pending'),
  approved: () => eq(cars.status, 'approved'),
  rejected: () => eq(cars.status, 'rejected'),
  live: () => and(eq(cars.status, 'approved'), eq(cars.paused, false)),
  paused: () => and(eq(cars.status, 'approved'), eq(cars.paused, true)),
};

const selectCars = () =>
  db
    .select({
      car: cars,
      owner: { ...person, role: users.role },
      rentals: sql<number>`(select count(*)::int from ${rentals} where ${rentals.carId} = ${cars.id})`,
      openRentals: sql<number>`(select count(*)::int from ${rentals} where ${rentals.carId} = ${cars.id}
        and ${rentals.status} in ('pending', 'confirmed', 'active'))`,
    })
    .from(cars)
    .innerJoin(users, eq(users.id, cars.ownerId));

const adminCarDto = ({ car, ...rest }: Awaited<ReturnType<typeof selectCars>>[number]) => ({
  ...car,
  ...rest,
  isCompany: rest.owner.role === 'admin',
  photos: fileUrls(car.photos),
  documents: fileUrls(car.documents),
});

export const adminCarRoutes = Router();

adminCarRoutes.get('/', async (req, res) => {
  const { q, page, status, owner, ownerId, fuel } = listQuery
    .extend({
      status: z.enum(STATUSES).optional(),
      owner: z.enum(['company', 'people']).optional(),
      ownerId: z.uuid().optional(),
      fuel: z.enum(fuelEnum.enumValues).optional(),
    })
    .parse(req.query);
  const name = sql`${cars.brand} || ' ' || ${cars.model} || ' ' || ${cars.plate}`;
  const where = and(
    isNull(cars.deletedAt),
    status && byStatus[status](),
    owner && eq(users.role, owner === 'company' ? 'admin' : 'user'),
    ownerId ? eq(cars.ownerId, ownerId) : undefined,
    fuel && eq(cars.fuel, fuel),
    q ? or(contains(name, q), contains(users.name, q), hasPhone(users.phone, q)) : undefined,
  );
  const [all, rows] = await Promise.all([
    db.select({ id: cars.id }).from(cars).innerJoin(users, eq(users.id, cars.ownerId)).where(where),
    selectCars()
      .where(where)
      .orderBy(
        sql`${cars.status} <> 'pending'`,
        sql`case when ${cars.status} = 'pending' then ${cars.createdAt} end`,
        desc(cars.createdAt),
        cars.id,
      )
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);
  res.json({ total: all.length, pageSize: PAGE_SIZE, items: rows.map(adminCarDto) });
});

adminCarRoutes.get('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const [row] = await selectCars().where(and(eq(cars.id, id), isNull(cars.deletedAt)));
  if (!row) throw notFound();
  res.json(adminCarDto(row));
});

adminCarRoutes.post('/', acceptPhotos(PHOTO_SLOTS), async (req, res) => {
  const { id: ownerId } = currentUser(res);
  const upload = readUpload(req);
  const details = await readCar(upload.data);
  const files = pickPhotos(upload.photos, ['front'], PHOTO_SLOTS.slice(1));
  const car = await withSavedPhotos(ownerId, files, false, async (photos) => {
    const [row] = await db
      .insert(cars)
      .values({ ownerId, ...details, photos, status: 'approved' })
      .returning()
      .catch(plateTaken);
    return row!;
  });
  announce(car);
  res.status(201).json({ id: car.id });
});

adminCarRoutes.put('/:id', acceptPhotos(PHOTO_SLOTS), async (req, res) => {
  const before = await findCar(idParams.parse(req.params).id);
  const upload = readUpload(req);
  const details = await readCar(upload.data);
  const files = pickPhotos(upload.photos, [], PHOTO_SLOTS);
  const car = await withSavedPhotos(before.ownerId, files, false, async (ids) => {
    const [row] = await db
      .update(cars)
      .set({ ...details, photos: { ...before.photos, ...ids }, isPhoto: before.isPhoto || !!ids.front })
      .where(and(eq(cars.id, before.id), isNull(cars.deletedAt)))
      .returning()
      .catch(plateTaken);
    if (!row) throw notFound();
    return row;
  });
  await deleteFiles(Object.keys(files).flatMap((slot) => before.photos[slot] ?? []));
  announce(car);
  res.status(204).end();
});

adminCarRoutes.patch('/:id', async (req, res) => {
  const { id } = await findCar(idParams.parse(req.params).id);
  const values = z
    .object({ paused: z.boolean(), featured: z.boolean() })
    .partial()
    .refine((changes) => Object.keys(changes).length > 0)
    .parse(req.body);
  const [car] = await db
    .update(cars)
    .set({ ...values, ...(values.featured && { featuredAt: new Date() }) })
    .where(eq(cars.id, id))
    .returning();
  if (!car) throw notFound();
  announce(car);
  res.status(204).end();
});

adminCarRoutes.delete('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { car, gone } = await db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(cars)
      .where(and(eq(cars.id, id), isNull(cars.deletedAt)))
      .for('update');
    if (!found) throw notFound();
    const booked = await tx.select({ status: rentals.status }).from(rentals).where(eq(rentals.carId, id));
    if (booked.some(({ status }) => ['pending', 'confirmed', 'active'].includes(status)))
      throw new ApiError(409, 'car-has-bookings');
    if (booked.length) {
      await tx.update(cars).set({ paused: true, deletedAt: new Date() }).where(eq(cars.id, id));
    } else {
      await tx.delete(cars).where(eq(cars.id, id));
    }
    return { car: found, gone: booked.length === 0 };
  });
  if (gone) await deleteFiles([...Object.values(car.photos), ...Object.values(car.documents)]);
  announce(car);
  res.status(204).end();
});
