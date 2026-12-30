import { and, desc, eq, isNull } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { balancePayments, fines, taxiEarnings, taxiImports } from '../../db/schema.ts';
import { ApiError, notFound } from '../../lib/errors.ts';
import { fileUrls } from '../../lib/files.ts';
import { live } from '../../lib/live.ts';
import { currentUser, requireUser } from '../../lib/session.ts';
import { idParams } from '../../lib/validation.ts';
import { getBalance, lockUser } from '../hosting/balance.ts';
import { announceRental } from '../rentals/routes.ts';
import { payRent } from './rent.ts';

const MAX_ROWS = 400;

const fineDto = (fine: typeof fines.$inferSelect) => ({
  id: fine.id,
  plate: fine.plate,
  violation: fine.violation,
  amount: fine.amount,
  occurredAt: fine.occurredAt.getTime(),
  dueAt: fine.dueAt?.getTime() ?? null,
  paidAt: fine.paidAt?.getTime() ?? null,
  photo: fileUrls(fine.photos).photo ?? null,
});

function payFine(id: string, driverId: string) {
  return db.transaction(async (tx) => {
    await lockUser(tx, driverId);
    const [fine] = await tx
      .select()
      .from(fines)
      .where(and(eq(fines.id, id), eq(fines.driverId, driverId), isNull(fines.cancelledAt)))
      .for('update');
    if (!fine) throw notFound();
    if (fine.paidAt) throw new ApiError(409, 'already-paid');
    if ((await getBalance(driverId, tx)).available < fine.amount) throw new ApiError(409, 'not-enough-money');
    await tx.insert(balancePayments).values({ userId: driverId, fineId: id, amount: fine.amount });
    const [updated] = await tx.update(fines).set({ paidAt: new Date() }).where(eq(fines.id, id)).returning();
    return updated!;
  });
}

export const driverRoutes = Router();
driverRoutes.use(requireUser);

driverRoutes.get('/earnings', async (_req, res) => {
  const rows = await db
    .select({ earning: taxiEarnings, source: taxiImports })
    .from(taxiEarnings)
    .innerJoin(taxiImports, eq(taxiImports.id, taxiEarnings.importId))
    .where(eq(taxiEarnings.userId, currentUser(res).id))
    .orderBy(desc(taxiImports.toDay), desc(taxiImports.createdAt))
    .limit(MAX_ROWS);
  res.json(
    rows.map(({ earning, source }) => ({
      id: earning.id,
      provider: source.provider,
      from: source.fromDay,
      to: source.toDay,
      orders: earning.orders,
      net: earning.netTetri / 100,
      commission: earning.commissionTetri / 100,
      cash: earning.cashTetri / 100,
      received: source.receivedAt !== null,
    })),
  );
});

driverRoutes.get('/fines', async (_req, res) => {
  const rows = await db
    .select()
    .from(fines)
    .where(and(eq(fines.driverId, currentUser(res).id), isNull(fines.cancelledAt)))
    .orderBy(desc(fines.occurredAt))
    .limit(MAX_ROWS);
  res.json(rows.map(fineDto));
});

driverRoutes.post('/fines/:id/pay', async (req, res) => {
  const fine = await payFine(idParams.parse(req.params).id, currentUser(res).id);
  live.tell(fine.driverId, 'fines', 'balance');
  live.tellAdmins();
  res.json(fineDto(fine));
});

driverRoutes.post('/rent/:id/pay', async (req, res) => {
  const { amount } = z.object({ amount: z.number().int().min(1) }).parse(req.body);
  await announceRental(await payRent(idParams.parse(req.params).id, currentUser(res).id, amount));
  res.status(204).end();
});
