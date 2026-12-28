import { and, desc, eq, inArray } from 'drizzle-orm';

import { db, type Db } from '../../db/client.ts';
import { cars, rentals, users, withdrawals } from '../../db/schema.ts';
import { ApiError } from '../../lib/errors.ts';
import { ownerEarning } from '../rentals/pricing.ts';
import { readSettings } from '../settings/store.ts';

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

  let available = 0;
  let held = 0;
  for (const { status, total, paid, percent } of earned) {
    if (status === 'completed' && paid >= total) available += ownerEarning(total, percent);
    else held += ownerEarning(total, percent);
  }
  for (const { status, amount } of taken) if (status !== 'rejected') available -= amount;
  return { available, held, withdrawals: taken };
}

export function requestWithdrawal(userId: string, amount: number, iban: string) {
  return db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
    const { available } = await getBalance(userId, tx);
    const { minWithdrawal } = await readSettings(tx);
    if (amount < minWithdrawal) throw new ApiError(409, 'withdrawal-too-small');
    if (amount > available) throw new ApiError(409, 'not-enough-money');
    const [row] = await tx.insert(withdrawals).values({ userId, amount, iban }).returning();
    return row!;
  });
}
