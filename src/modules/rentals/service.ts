import { and, eq, gt, inArray, lt, ne, or, type SQL, sum } from 'drizzle-orm';

import { db, type Db } from '../../db/client.ts';
import {
  balancePayments,
  cars,
  type FileMap,
  type PriceTerms,
  rentals,
  users,
  verifications,
} from '../../db/schema.ts';
import { ApiError, notFound } from '../../lib/errors.ts';
import { getBalance } from '../hosting/balance.ts';
import { readSettings } from '../settings/store.ts';
import { calculatePrice, nextDayPrice, OWNER_PLACE } from './pricing.ts';

export type Rental = typeof rentals.$inferSelect;
export type NewRental = {
  carId: string;
  startOffset: number;
  days: number;
  extras: string[];
  pickupId?: string;
  deliveryAddress?: string;
  total: number;
};

export const settingsChanged = () => new ApiError(409, 'settings-changed');

const DAY = 24 * 60 * 60 * 1000;
const addDays = (date: Date, days: number) => new Date(date.getTime() + days * DAY);

async function lockCar(tx: Db, id: string) {
  const [car] = await tx.select().from(cars).where(eq(cars.id, id)).for('update');
  if (!car) throw notFound();
  return car;
}

async function findRental(id: string) {
  const [rental] = await db.select().from(rentals).where(eq(rentals.id, id));
  if (!rental) throw notFound();
  return rental;
}

async function findMyRental(id: string, renterId: string) {
  const rental = await findRental(id);
  if (rental.renterId !== renterId) throw notFound();
  return rental;
}

async function assertFree(tx: Db, carId: string, startsAt: Date, endsAt: Date, exceptId?: string) {
  const now = new Date();
  const stillOut = startsAt <= now ? eq(rentals.status, 'active') : undefined;
  const taken = await tx.$count(
    rentals,
    and(
      eq(rentals.carId, carId),
      inArray(rentals.status, ['confirmed', 'active']),
      lt(rentals.startsAt, endsAt),
      or(gt(rentals.endsAt, startsAt), stillOut),
      exceptId ? ne(rentals.id, exceptId) : undefined,
    ),
  );
  if (taken) throw new ApiError(409, 'car-busy');
}

export function createRental(renterId: string, input: NewRental) {
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, renterId)).for('update');
    const [check] = await tx.select().from(verifications).where(eq(verifications.userId, renterId));
    if (check?.status !== 'approved') throw new ApiError(403, 'not-verified');
    const open = await tx.$count(
      rentals,
      and(eq(rentals.renterId, renterId), inArray(rentals.status, ['pending', 'confirmed', 'active'])),
    );
    if (open) throw new ApiError(409, 'already-renting');

    const car = await lockCar(tx, input.carId);
    if (car.status !== 'approved' || car.paused) throw notFound();
    if (car.ownerId === renterId) throw new ApiError(409, 'own-car');
    const current = await readSettings(tx);
    const { maxDays, startWithinDays } = current.booking;
    const extras = current.extras.filter(({ id, active }) => active && input.extras.includes(id));
    if (extras.length < input.extras.length || input.days > maxDays || input.startOffset >= startWithinDays)
      throw settingsChanged();
    const pickupId = car.place ? OWNER_PLACE : input.pickupId;
    if (!pickupId) throw new ApiError(400, 'pickup-missing');
    const pickup = current.pickupPoints.find(({ id }) => id === pickupId);
    const allowed = pickup && (!car.pickupIds || car.pickupIds.includes(pickupId));
    if (!car.place && !allowed) throw settingsChanged();
    const wantsDelivery = extras.some(({ needsAddress }) => needsAddress);
    if (wantsDelivery && (input.deliveryAddress ?? '').length < 3) throw new ApiError(400, 'address-missing');
    const priceTerms: PriceTerms = {
      pricePerDay: car.pricePerDay,
      extras: extras.map(({ id, name, pricePerDay }) => ({ id, name, pricePerDay })),
      discounts: current.discounts,
    };
    const price = calculatePrice(priceTerms, input.days);
    if (price.total !== input.total) throw settingsChanged();

    const startsAt = addDays(new Date(), input.startOffset);
    const endsAt = addDays(startsAt, input.days);
    await assertFree(tx, car.id, startsAt, endsAt);
    const [rental] = await tx
      .insert(rentals)
      .values({
        carId: car.id,
        renterId,
        startsAt,
        endsAt,
        days: input.days,
        extras: extras.map(({ id }) => id),
        pickupId,
        place: car.place,
        pickup: car.place ? null : pickup,
        deliveryAddress: wantsDelivery ? input.deliveryAddress : null,
        priceTerms,
        ...price,
        commissionPercent: current.commissionPercent,
      })
      .returning();
    return rental!;
  });
}

export async function answerRental(id: string, ownerId: string, answer: 'confirmed' | 'declined') {
  const { carId } = await findRental(id);
  return db.transaction(async (tx) => {
    const car = await lockCar(tx, carId);
    if (car.ownerId !== ownerId) throw notFound();
    const [rental] = await tx.select().from(rentals).where(eq(rentals.id, id)).for('update');
    if (rental?.status !== 'pending') throw new ApiError(409, 'already-answered');
    if (rental.cancelRequest === 'pending') throw new ApiError(409, 'cancel-requested');

    const startsAt = new Date(Math.max(rental.startsAt.getTime(), Date.now()));
    const endsAt = addDays(startsAt, rental.days);
    if (answer === 'confirmed') await assertFree(tx, carId, startsAt, endsAt, id);
    const [updated] = await tx
      .update(rentals)
      .set(answer === 'confirmed' ? { status: answer, startsAt, endsAt } : { status: answer })
      .where(eq(rentals.id, id))
      .returning();
    return updated!;
  });
}

export async function cancelByRenter(id: string, renterId: string) {
  await findMyRental(id, renterId);
  return db.transaction(async (tx) => {
    const [rental] = await tx.select().from(rentals).where(eq(rentals.id, id)).for('update');
    if (rental?.status !== 'pending' && rental?.status !== 'confirmed')
      throw new ApiError(409, 'cannot-cancel');
    const [updated] = await tx
      .update(rentals)
      .set(
        rental.status === 'pending'
          ? { status: 'cancelled', cancelRequest: null }
          : { cancelRequest: 'pending' },
      )
      .where(eq(rentals.id, id))
      .returning();
    return updated!;
  });
}

export async function paidFromBalance(tx: Db, rentalId: string) {
  const [row] = await tx
    .select({ amount: sum(balancePayments.amount).mapWith(Number) })
    .from(balancePayments)
    .where(eq(balancePayments.rentalId, rentalId));
  return row?.amount ?? 0;
}

const cancelAndRefund = (where: SQL | undefined) =>
  db.transaction(async (tx) => {
    const [rental] = await tx.select().from(rentals).where(where).for('update');
    if (!rental) return;
    const refund = await paidFromBalance(tx, rental.id);
    const [updated] = await tx
      .update(rentals)
      .set({
        status: 'cancelled',
        cancelRequest: 'approved',
        paidAmount: Math.max(0, rental.paidAmount - refund),
      })
      .where(eq(rentals.id, rental.id))
      .returning();
    return updated;
  });

export async function answerCancel(id: string, answer: 'approved' | 'rejected', ownerId?: string) {
  const { carId } = await findRental(id);
  if (ownerId && !(await db.$count(cars, and(eq(cars.id, carId), eq(cars.ownerId, ownerId)))))
    throw notFound();
  const waiting = and(
    eq(rentals.id, id),
    eq(rentals.cancelRequest, 'pending'),
    inArray(rentals.status, ['pending', 'confirmed']),
  );
  if (answer === 'approved') {
    const cancelled = await cancelAndRefund(waiting);
    if (!cancelled) throw new ApiError(409, 'already-answered');
    return cancelled;
  }
  const [rental] = await db.update(rentals).set({ cancelRequest: answer }).where(waiting).returning();
  if (!rental) throw new ApiError(409, 'already-answered');
  return rental;
}

export async function cancelByAdmin(id: string) {
  await findRental(id);
  const rental = await cancelAndRefund(
    and(eq(rentals.id, id), inArray(rentals.status, ['pending', 'confirmed'])),
  );
  if (!rental) throw new ApiError(409, 'cannot-cancel');
  return rental;
}

export async function completeByAdmin(id: string) {
  await findRental(id);
  return returnCar(id, null);
}

export async function extendRental(id: string, renterId: string) {
  const { carId } = await findMyRental(id, renterId);
  return db.transaction(async (tx) => {
    await lockCar(tx, carId);
    const [rental] = await tx.select().from(rentals).where(eq(rentals.id, id)).for('update');
    if (rental?.status !== 'confirmed' && rental?.status !== 'active')
      throw new ApiError(409, 'cannot-extend');
    const { booking } = await readSettings(tx);
    if (rental.days >= booking.maxDays) throw new ApiError(409, 'too-long');
    if (rental.cancelRequest === 'pending') throw new ApiError(409, 'cancel-requested');
    const endsAt = addDays(rental.endsAt, 1);
    await assertFree(tx, carId, rental.startsAt, endsAt, id);
    const [updated] = await tx
      .update(rentals)
      .set({ endsAt, days: rental.days + 1, total: rental.total + nextDayPrice(rental) })
      .where(eq(rentals.id, id))
      .returning();
    return updated!;
  });
}

export async function setLocked(id: string, renterId: string, locked: boolean) {
  await findMyRental(id, renterId);
  const [rental] = await db
    .update(rentals)
    .set({ locked })
    .where(and(eq(rentals.id, id), eq(rentals.status, 'active')))
    .returning();
  if (!rental) throw new ApiError(409, 'not-picked-up');
  return rental;
}

export async function assertCanInspect(id: string, renterId: string, stage: 'pickup' | 'return') {
  const rental = await findMyRental(id, renterId);
  if (stage === 'return') {
    if (rental.status !== 'active') throw new ApiError(409, 'not-picked-up');
    return;
  }
  const now = new Date();
  if (rental.status !== 'confirmed') throw new ApiError(409, 'not-confirmed');
  if (rental.startsAt > now) throw new ApiError(409, 'too-early');
  if (rental.endsAt <= now) throw new ApiError(409, 'rental-expired');
}

export async function pickUp(id: string, renterId: string, pickupPhotos: FileMap) {
  const { carId } = await findMyRental(id, renterId);
  return db.transaction(async (tx) => {
    await lockCar(tx, carId);
    const out = await tx.$count(rentals, and(eq(rentals.carId, carId), eq(rentals.status, 'active')));
    if (out) throw new ApiError(409, 'car-busy');
    const [rental] = await tx
      .update(rentals)
      .set({ status: 'active', pickedUpAt: new Date(), locked: false, pickupPhotos, cancelRequest: null })
      .where(and(eq(rentals.id, id), eq(rentals.status, 'confirmed')))
      .returning();
    if (!rental) throw new ApiError(409, 'not-confirmed');
    return rental;
  });
}

export async function returnCar(id: string, returnPhotos: FileMap | null) {
  const [rental] = await db
    .update(rentals)
    .set({ status: 'completed', returnedAt: new Date(), locked: true, returnPhotos })
    .where(and(eq(rentals.id, id), eq(rentals.status, 'active')))
    .returning();
  if (!rental) throw new ApiError(409, 'not-picked-up');
  return rental;
}

export async function setPaid(id: string, paid: boolean) {
  const { carId } = await findRental(id);
  return db.transaction(async (tx) => {
    const { ownerId } = await lockCar(tx, carId);
    await tx.select({ id: users.id }).from(users).where(eq(users.id, ownerId)).for('update');
    const [rental] = await tx.select().from(rentals).where(eq(rentals.id, id)).for('update');
    const allowed = ['confirmed', 'active', 'completed', ...(paid ? [] : ['cancelled'])];
    if (!rental || !allowed.includes(rental.status)) throw new ApiError(409, 'cannot-pay');
    const fromBalance = rental.status === 'cancelled' ? 0 : await paidFromBalance(tx, id);
    if (!paid && fromBalance && rental.paidAmount <= fromBalance)
      throw new ApiError(409, 'paid-from-balance');
    const [updated] = await tx
      .update(rentals)
      .set({ paidAmount: paid ? rental.total : fromBalance })
      .where(eq(rentals.id, id))
      .returning();
    if (!paid && (await getBalance(ownerId, tx)).available < 0) throw new ApiError(409, 'already-withdrawn');
    return updated!;
  });
}
