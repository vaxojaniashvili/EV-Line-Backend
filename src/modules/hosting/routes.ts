import { and, desc, eq, ne } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { config } from '../../config.ts';
import { db } from '../../db/client.ts';
import { cars, rentals, users, type withdrawals } from '../../db/schema.ts';
import { ApiError, isUniqueViolation, notFound } from '../../lib/errors.ts';
import {
  acceptPhotos,
  deleteFiles,
  fileUrls,
  pickPhotos,
  readUpload,
  withSavedPhotos,
} from '../../lib/files.ts';
import { parseIban } from '../../lib/iban.ts';
import { currentUser, requireUser } from '../../lib/session.ts';
import { idParams } from '../../lib/validation.ts';
import type { CarRow } from '../cars.ts';
import { ownerEarning } from '../rentals/pricing.ts';
import { answerRental, type Rental } from '../rentals/service.ts';
import { getBalance, requestWithdrawal } from './balance.ts';

const PHOTO_SLOTS = ['front', 'back', 'side', 'interior'];
const DOCUMENT_SLOTS = ['registration', 'identity'];
const acceptListing = acceptPhotos([...PHOTO_SLOTS, ...DOCUMENT_SLOTS]);

/** AB-123-CD, or the older ABC-123. */
const plate = z
  .string()
  .transform((value) => value.toUpperCase().replace(/[^A-Z0-9]/g, ''))
  .pipe(z.string().regex(/^([A-Z]{2}\d{3}[A-Z]{2}|[A-Z]{3}\d{3})$/))
  .transform((value) =>
    value.replace(/^([A-Z]+)(\d{3})([A-Z]*)$/, (_, a, b, c) => [a, b, c].filter(Boolean).join('-')),
  );

const listingSchema = z
  .object({
    brand: z.string().trim().min(2).max(40),
    model: z.string().trim().min(1).max(60),
    year: z
      .number()
      .int()
      .min(1990)
      .refine((year) => year <= new Date().getFullYear() + 1),
    plate,
    fuel: z.enum(['electric', 'hybrid']),
    body: z.enum(['suv', 'sedan']),
    seats: z.number().int().min(1).max(9),
    rangeKm: z.number().int().min(50).max(1500),
    pricePerDay: z.number().int().min(30).max(5000),
    place: z.object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      address: z.string().trim().min(3).max(120),
    }),
    description: z.string().trim().max(500),
  })
  .transform(({ body, description, ...rest }) => ({
    ...rest,
    categories: rest.fuel === 'electric' ? ['electric', body] : [body],
    description: { ka: description, en: description, ru: description },
  }));

/** The owner's own view of a car. The document photos are not sent back. */
const listingDto = (car: CarRow) => ({
  id: car.id,
  status: car.status,
  rejectReason: car.rejectReason,
  paused: car.paused,
  brand: car.brand,
  model: car.model,
  year: car.year,
  plate: car.plate,
  fuel: car.fuel,
  body: car.categories.includes('suv') ? 'suv' : 'sedan',
  seats: car.seats,
  rangeKm: car.rangeKm,
  pricePerDay: car.pricePerDay,
  place: car.place ?? undefined,
  description: car.description.ka,
  photos: fileUrls(car.photos),
});

const requestDto = (rental: Rental, renterName: string) => ({
  id: rental.id,
  listingId: rental.carId,
  renterName,
  startsAt: rental.startsAt.getTime(),
  endsAt: rental.endsAt.getTime(),
  days: rental.days,
  total: rental.total,
  earning: ownerEarning(rental.total, rental.commissionPercent),
  status: rental.status,
  inspections: { pickup: fileUrls(rental.pickupPhotos ?? {}), return: fileUrls(rental.returnPhotos ?? {}) },
});

const withdrawalDto = (row: typeof withdrawals.$inferSelect) => ({
  id: row.id,
  amount: row.amount,
  ibanLast4: row.iban.slice(-4),
  status: row.status,
  createdAt: row.createdAt.getTime(),
});

const pick = (all: Record<string, string>, slots: string[]) =>
  Object.fromEntries(Object.entries(all).filter(([slot]) => slots.includes(slot)));
const isDocument = (slot: string) => DOCUMENT_SLOTS.includes(slot);
const plateTaken = (error: unknown) => {
  throw isUniqueViolation(error) ? new ApiError(409, 'plate-taken') : error;
};

async function findMine(id: string, ownerId: string) {
  const [car] = await db
    .select()
    .from(cars)
    .where(and(eq(cars.id, id), eq(cars.ownerId, ownerId)));
  if (!car) throw notFound();
  return car;
}

export const hostingRoutes = Router();
hostingRoutes.use(requireUser);

hostingRoutes.get('/listings', async (_req, res) => {
  const rows = await db
    .select()
    .from(cars)
    .where(eq(cars.ownerId, currentUser(res).id))
    .orderBy(desc(cars.createdAt));
  res.json(rows.map(listingDto));
});

hostingRoutes.post('/listings', acceptListing, async (req, res) => {
  const { id: ownerId } = currentUser(res);
  const upload = readUpload(req);
  const details = listingSchema.parse(upload.data);
  const files = pickPhotos(upload.photos, [...PHOTO_SLOTS, ...DOCUMENT_SLOTS]);
  const car = await withSavedPhotos(ownerId, files, isDocument, async (ids) => {
    const photos = pick(ids, PHOTO_SLOTS);
    const documents = pick(ids, DOCUMENT_SLOTS);
    const rows = await db
      .insert(cars)
      .values({ ownerId, ...details, photos, documents })
      .returning()
      .catch(plateTaken);
    return rows[0]!;
  });
  res.status(201).json(listingDto(car));
});

/** Corrects a rejected car and sends it for review again. Photos that are not sent stay as they were. */
hostingRoutes.put('/listings/:id', acceptListing, async (req, res) => {
  const { id: ownerId } = currentUser(res);
  const before = await findMine(idParams.parse(req.params).id, ownerId);
  if (before.status !== 'rejected') throw new ApiError(409, 'not-rejected');
  const upload = readUpload(req);
  const details = listingSchema.parse(upload.data);
  const files = pickPhotos(upload.photos, [], [...PHOTO_SLOTS, ...DOCUMENT_SLOTS]);
  const car = await withSavedPhotos(ownerId, files, isDocument, async (ids) => {
    const photos = { ...before.photos, ...pick(ids, PHOTO_SLOTS) };
    const documents = { ...before.documents, ...pick(ids, DOCUMENT_SLOTS) };
    const rows = await db
      .update(cars)
      .set({ ...details, photos, documents, status: 'pending', rejectReason: null })
      .where(and(eq(cars.id, before.id), eq(cars.status, 'rejected')))
      .returning()
      .catch(plateTaken);
    if (!rows[0]) throw new ApiError(409, 'not-rejected');
    return rows[0];
  });
  const old: Record<string, string> = { ...before.photos, ...before.documents };
  await deleteFiles(Object.keys(files).flatMap((slot) => old[slot] ?? []));
  res.json(listingDto(car));
});

hostingRoutes.patch('/listings/:id', async (req, res) => {
  const { paused } = z.object({ paused: z.boolean() }).parse(req.body);
  const { id } = await findMine(idParams.parse(req.params).id, currentUser(res).id);
  const [car] = await db.update(cars).set({ paused }).where(eq(cars.id, id)).returning();
  res.json(listingDto(car!));
});

/** Only for cars that were never published. Published ones have bookings and money, so they are paused. */
hostingRoutes.delete('/listings/:id', async (req, res) => {
  const { id } = await findMine(idParams.parse(req.params).id, currentUser(res).id);
  const [car] = await db
    .delete(cars)
    .where(and(eq(cars.id, id), ne(cars.status, 'approved')))
    .returning();
  if (!car) throw new ApiError(409, 'already-published');
  await deleteFiles([...Object.values(car.photos), ...Object.values(car.documents)]);
  res.status(204).end();
});

/** Bookings that other people made for my cars. */
hostingRoutes.get('/requests', async (_req, res) => {
  const rows = await db
    .select({ rental: rentals, renterName: users.name })
    .from(rentals)
    .innerJoin(cars, eq(cars.id, rentals.carId))
    .innerJoin(users, eq(users.id, rentals.renterId))
    .where(eq(cars.ownerId, currentUser(res).id))
    .orderBy(desc(rentals.createdAt));
  res.json(rows.map(({ rental, renterName }) => requestDto(rental, renterName)));
});

/** The car's owner decides, not the app's admin. */
hostingRoutes.post('/requests/:id/answer', async (req, res) => {
  const { answer } = z.object({ answer: z.enum(['confirmed', 'declined']) }).parse(req.body);
  const rental = await answerRental(idParams.parse(req.params).id, currentUser(res).id, answer);
  const [renter] = await db.select().from(users).where(eq(users.id, rental.renterId));
  res.json(requestDto(rental, renter!.name));
});

hostingRoutes.get('/balance', async (_req, res) => {
  const { withdrawals: rows, ...money } = await getBalance(currentUser(res).id);
  res.json({ ...money, commissionPercent: config.COMMISSION_PERCENT, withdrawals: rows.map(withdrawalDto) });
});

hostingRoutes.post('/withdrawals', async (req, res) => {
  const input = z.object({ amount: z.number().int().min(1), iban: z.string().max(60) }).parse(req.body);
  const iban = parseIban(input.iban);
  if (!iban) throw new ApiError(400, 'invalid-iban');
  res.status(201).json(withdrawalDto(await requestWithdrawal(currentUser(res).id, input.amount, iban)));
});
