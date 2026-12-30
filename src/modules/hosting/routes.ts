import { and, desc, eq, isNull, ne } from 'drizzle-orm';
import { type RequestHandler, Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { cars, type LocalizedText, rentals, users, type withdrawals } from '../../db/schema.ts';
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
import { live } from '../../lib/live.ts';
import { currentUser, requireUser } from '../../lib/session.ts';
import { idParams } from '../../lib/validation.ts';
import type { CarRow } from '../cars.ts';
import { ownerEarning } from '../rentals/pricing.ts';
import { announceRental, extrasOf } from '../rentals/routes.ts';
import { answerCancel, answerRental, type Rental, settingsChanged } from '../rentals/service.ts';
import { readSettings, reasonTexts } from '../settings/store.ts';
import { findRentDebt } from '../driver/rent.ts';
import { getBalance, requestWithdrawal, taxiCredit } from './balance.ts';
import { carFields } from './car-fields.ts';

const PHOTO_SLOTS = ['front', 'back', 'side', 'interior'];
const DOCUMENT_SLOTS = ['registration', 'identity'];
const acceptListing = acceptPhotos([...PHOTO_SLOTS, ...DOCUMENT_SLOTS]);

const listingSchema = z
  .object({
    ...carFields,
    body: z.enum(['suv', 'sedan']),
    place: z.object({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
      address: z.string().trim().min(3).max(120),
    }),
    description: z.string().trim().max(500),
    agreedPercent: z.number().int(),
  })
  .transform(({ body, description, ...rest }) => ({
    ...rest,
    categories: rest.fuel === 'electric' ? ['electric', body] : [body],
    description: { ka: description, en: description, ru: description },
  }));

async function readListing(data: unknown) {
  const details = listingSchema.parse(data);
  const { carPrice, commissionPercent } = await readSettings();
  if (details.pricePerDay < carPrice.min || details.pricePerDay > carPrice.max) throw settingsChanged();
  if (details.agreedPercent !== commissionPercent) throw settingsChanged();
  return details;
}

const listingDto = (car: CarRow, reasons: LocalizedText[]) => ({
  id: car.id,
  status: car.status,
  rejectReason: reasonTexts(reasons, car.rejectReason),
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
  extras: extrasOf(rental),
  deliveryAddress: rental.deliveryAddress,
  total: rental.total,
  earning: ownerEarning(rental.total, rental.commissionPercent),
  status: rental.status,
  paid: rental.paidAmount >= rental.total,
  cancelRequest: rental.cancelRequest,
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
    .where(and(eq(cars.id, id), eq(cars.ownerId, ownerId), isNull(cars.deletedAt)));
  if (!car) throw notFound();
  return car;
}

const announceListing = (ownerId: string) => {
  live.tell(ownerId, 'listings');
  live.tellAdmins();
};

const MAX_WAITING = 10;
const fewWaiting: RequestHandler = async (_req, res, next) => {
  const mine = eq(cars.ownerId, currentUser(res).id);
  const waiting = await db.$count(cars, and(mine, eq(cars.status, 'pending'), isNull(cars.deletedAt)));
  if (waiting >= MAX_WAITING) throw new ApiError(409, 'too-many-listings');
  next();
};

export const hostingRoutes = Router();
hostingRoutes.use(requireUser);

hostingRoutes.get('/listings', async (_req, res) => {
  const rows = await db
    .select()
    .from(cars)
    .where(and(eq(cars.ownerId, currentUser(res).id), isNull(cars.deletedAt)))
    .orderBy(desc(cars.createdAt));
  const { rejectReasons } = await readSettings();
  res.json(rows.map((car) => listingDto(car, rejectReasons.cars)));
});

hostingRoutes.post('/listings', fewWaiting, acceptListing, async (req, res) => {
  const { id: ownerId } = currentUser(res);
  const upload = readUpload(req);
  const details = await readListing(upload.data);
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
  announceListing(ownerId);
  res.status(201).json(listingDto(car, []));
});

hostingRoutes.put('/listings/:id', acceptListing, async (req, res) => {
  const { id: ownerId } = currentUser(res);
  const before = await findMine(idParams.parse(req.params).id, ownerId);
  if (before.status !== 'rejected') throw new ApiError(409, 'not-rejected');
  const upload = readUpload(req);
  const details = await readListing(upload.data);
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
  announceListing(ownerId);
  res.json(listingDto(car, []));
});

hostingRoutes.patch('/listings/:id', async (req, res) => {
  const { paused } = z.object({ paused: z.boolean() }).parse(req.body);
  const { id } = await findMine(idParams.parse(req.params).id, currentUser(res).id);
  const [car] = await db.update(cars).set({ paused }).where(eq(cars.id, id)).returning();
  announceListing(car!.ownerId);
  live.tellEveryone('cars');
  res.json(listingDto(car!, []));
});

hostingRoutes.delete('/listings/:id', async (req, res) => {
  const { id } = await findMine(idParams.parse(req.params).id, currentUser(res).id);
  const [car] = await db
    .delete(cars)
    .where(and(eq(cars.id, id), ne(cars.status, 'approved')))
    .returning();
  if (!car) throw new ApiError(409, 'already-published');
  await deleteFiles([...Object.values(car.photos), ...Object.values(car.documents)]);
  announceListing(car.ownerId);
  res.status(204).end();
});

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

hostingRoutes.post('/requests/:id/answer', async (req, res) => {
  const { answer } = z.object({ answer: z.enum(['confirmed', 'declined']) }).parse(req.body);
  const rental = await answerRental(idParams.parse(req.params).id, currentUser(res).id, answer);
  await announceRental(rental);
  const [renter] = await db.select().from(users).where(eq(users.id, rental.renterId));
  res.json(requestDto(rental, renter!.name));
});

hostingRoutes.post('/requests/:id/cancellation', async (req, res) => {
  const { status } = z.object({ status: z.enum(['approved', 'rejected']) }).parse(req.body);
  await announceRental(await answerCancel(idParams.parse(req.params).id, status, currentUser(res).id));
  res.status(204).end();
});

hostingRoutes.get('/balance', async (_req, res) => {
  const { id } = currentUser(res);
  const [balance, rent] = await Promise.all([getBalance(id), findRentDebt(id)]);
  res.json({
    available: balance.available,
    held: balance.held,
    withdrawals: balance.withdrawals.map(withdrawalDto),
    payments: balance.payments.map(({ id, amount, createdAt, brand, model, violation }) => ({
      id,
      kind: violation === null ? 'rent' : 'fine',
      title: violation ?? `${brand} ${model}`,
      amount,
      createdAt: createdAt.getTime(),
    })),
    taxi: balance.taxi.map(({ earning, source }) => ({
      id: earning.id,
      provider: source.provider,
      from: source.fromDay,
      to: source.toDay,
      amount: taxiCredit(earning) / 100,
      received: source.receivedAt !== null,
    })),
    rent,
  });
});

hostingRoutes.post('/withdrawals', async (req, res) => {
  const input = z.object({ amount: z.number().int().min(1), iban: z.string().max(60) }).parse(req.body);
  const iban = parseIban(input.iban);
  if (!iban) throw new ApiError(400, 'invalid-iban');
  const withdrawal = await requestWithdrawal(currentUser(res).id, input.amount, iban);
  live.tell(withdrawal.userId, 'balance');
  live.tellAdmins();
  res.status(201).json(withdrawalDto(withdrawal));
});
