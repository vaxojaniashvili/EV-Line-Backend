import { and, desc, eq, inArray, isNull, notInArray, or } from 'drizzle-orm';

import { db, type Db } from '../../db/client.ts';
import {
  balancePayments,
  cars,
  fines,
  rentals,
  taxiEarnings,
  taxiImports,
  users,
  withdrawals,
} from '../../db/schema.ts';
import { ApiError } from '../../lib/errors.ts';
import { ownerEarning } from '../rentals/pricing.ts';
import { readSettings } from '../settings/store.ts';

export const taxiCredit = ({ netTetri, cashTetri }: { netTetri: number; cashTetri: number }) =>
  netTetri - cashTetri;

export const lockUser = (tx: Db, id: string) =>
  tx.select({ id: users.id }).from(users).where(eq(users.id, id)).for('update');

export async function getBalance(ownerId: string, tx: Db = db) {
  const earned = await tx
    .select({
      status: rentals.status,
      total: rentals.total,
      paid: rentals.paidAmount,
      percent: rentals.commissionPercent,
    })
    .from(rentals)
    .innerJoin(cars, eq(cars.id, rentals.carId))
    .where(and(eq(cars.ownerId, ownerId), inArray(rentals.status, ['confirmed', 'active', 'completed'])));
  const taken = await tx
    .select()
    .from(withdrawals)
    .where(eq(withdrawals.userId, ownerId))
    .orderBy(desc(withdrawals.createdAt));

  const payments = await tx
    .select({
      id: balancePayments.id,
      amount: balancePayments.amount,
      createdAt: balancePayments.createdAt,
      brand: cars.brand,
      model: cars.model,
      violation: fines.violation,
    })
    .from(balancePayments)
    .leftJoin(rentals, eq(rentals.id, balancePayments.rentalId))
    .leftJoin(cars, eq(cars.id, rentals.carId))
    .leftJoin(fines, eq(fines.id, balancePayments.fineId))
    .where(
      and(
        eq(balancePayments.userId, ownerId),
        isNull(fines.cancelledAt),
        or(isNull(rentals.id), notInArray(rentals.status, ['cancelled', 'declined'])),
      ),
    )
    .orderBy(desc(balancePayments.createdAt));
  const taxi = await tx
    .select({ earning: taxiEarnings, source: taxiImports })
    .from(taxiEarnings)
    .innerJoin(taxiImports, eq(taxiImports.id, taxiEarnings.importId))
    .where(eq(taxiEarnings.userId, ownerId))
    .orderBy(desc(taxiImports.toDay), desc(taxiImports.createdAt));

  let available = 0;
  let held = 0;
  let availableTetri = 0;
  let heldTetri = 0;
  for (const { earning, source } of taxi) {
    if (source.receivedAt) availableTetri += taxiCredit(earning);
    else heldTetri += taxiCredit(earning);
  }
  for (const { status, total, paid, percent } of earned) {
    if (status === 'completed' && paid >= total) available += ownerEarning(total, percent);
    else held += ownerEarning(total, percent);
  }
  for (const { status, amount } of taken) if (status !== 'rejected') available -= amount;
  for (const { amount } of payments) available -= amount;
  return {
    available: (available * 100 + availableTetri) / 100,
    held: (held * 100 + heldTetri) / 100,
    withdrawals: taken,
    payments,
    taxi,
  };
}

export function requestWithdrawal(userId: string, amount: number, iban: string) {
  return db.transaction(async (tx) => {
    await lockUser(tx, userId);
    const { available } = await getBalance(userId, tx);
    const { minWithdrawal } = await readSettings(tx);
    if (amount < minWithdrawal) throw new ApiError(409, 'withdrawal-too-small');
    if (amount > available) throw new ApiError(409, 'not-enough-money');
    const [row] = await tx.insert(withdrawals).values({ userId, amount, iban }).returning();
    return row!;
  });
}
