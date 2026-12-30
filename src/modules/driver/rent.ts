import { and, eq, inArray, lt } from 'drizzle-orm';

import { db, type Db } from '../../db/client.ts';
import { balancePayments, cars, rentals } from '../../db/schema.ts';
import { ApiError, logError, notFound } from '../../lib/errors.ts';
import { getBalance, lockUser } from '../hosting/balance.ts';
import { announceRental } from '../rentals/routes.ts';
import type { Rental } from '../rentals/service.ts';

const DAY = 24 * 60 * 60 * 1000;
const PAYABLE = ['confirmed', 'active', 'completed'] as const;
const COLLECTED = ['active', 'completed'] as const;

export function rentSoFar({ startsAt, days, total }: Pick<Rental, 'startsAt' | 'days' | 'total'>, now: Date) {
  const started = Math.floor((now.getTime() - startsAt.getTime()) / DAY) + 1;
  return Math.round((total * Math.min(days, Math.max(0, started))) / days);
}

const unpaid = lt(rentals.paidAmount, rentals.total);

export async function findRentDebt(renterId: string) {
  const [row] = await db
    .select({ rental: rentals, brand: cars.brand, model: cars.model })
    .from(rentals)
    .innerJoin(cars, eq(cars.id, rentals.carId))
    .where(and(eq(rentals.renterId, renterId), inArray(rentals.status, PAYABLE), unpaid))
    .orderBy(rentals.startsAt)
    .limit(1);
  if (!row) return null;
  const { rental, brand, model } = row;
  return {
    rentalId: rental.id,
    car: `${brand} ${model}`,
    left: rental.total - rental.paidAmount,
    total: rental.total,
    autoPay: rental.autoPay,
  };
}

async function pay(tx: Db, rental: Rental, amount: number) {
  await tx.insert(balancePayments).values({ userId: rental.renterId, rentalId: rental.id, amount });
  const [updated] = await tx
    .update(rentals)
    .set({ paidAmount: rental.paidAmount + amount })
    .where(eq(rentals.id, rental.id))
    .returning();
  return updated!;
}

export function payRent(id: string, renterId: string, amount: number) {
  return db.transaction(async (tx) => {
    await lockUser(tx, renterId);
    const [rental] = await tx
      .select()
      .from(rentals)
      .where(and(eq(rentals.id, id), eq(rentals.renterId, renterId)))
      .for('update');
    if (!rental) throw notFound();
    const canPay = (PAYABLE as readonly string[]).includes(rental.status);
    if (!canPay || amount > rental.total - rental.paidAmount) throw new ApiError(409, 'cannot-pay');
    if ((await getBalance(renterId, tx)).available < amount) throw new ApiError(409, 'not-enough-money');
    return pay(tx, rental, amount);
  });
}

export async function collectRent(renterId: string) {
  const paid = await db.transaction(async (tx) => {
    await lockUser(tx, renterId);
    const open = await tx
      .select()
      .from(rentals)
      .where(
        and(
          eq(rentals.renterId, renterId),
          eq(rentals.autoPay, true),
          inArray(rentals.status, COLLECTED),
          unpaid,
        ),
      )
      .orderBy(rentals.startsAt)
      .for('update');
    if (!open.length) return [];
    let left = Math.floor((await getBalance(renterId, tx)).available);
    const done: Rental[] = [];
    for (const rental of open) {
      const due = rental.status === 'completed' ? rental.total : rentSoFar(rental, new Date());
      const amount = Math.min(left, due - rental.paidAmount);
      if (amount <= 0) continue;
      done.push(await pay(tx, rental, amount));
      left -= amount;
    }
    return done;
  });
  for (const rental of paid) await announceRental(rental);
}

export async function collectAllRents() {
  const renters = await db
    .selectDistinct({ id: rentals.renterId })
    .from(rentals)
    .where(and(eq(rentals.autoPay, true), inArray(rentals.status, COLLECTED), unpaid));
  for (const { id } of renters) await collectRent(id).catch(logError);
}

export async function setAutoPay(id: string, autoPay: boolean) {
  const [rental] = await db
    .update(rentals)
    .set({ autoPay })
    .where(and(eq(rentals.id, id), inArray(rentals.status, PAYABLE)))
    .returning();
  if (!rental) throw new ApiError(409, 'cannot-pay');
  if (autoPay) await collectRent(rental.renterId);
  const [current] = await db.select().from(rentals).where(eq(rentals.id, id));
  return current!;
}
