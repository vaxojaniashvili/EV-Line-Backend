import { and, desc, eq, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { cars, rentals, sessions, users, verifications } from '../../db/schema.ts';
import { ApiError, notFound } from '../../lib/errors.ts';
import { fileUrl, fileUrls } from '../../lib/files.ts';
import { live } from '../../lib/live.ts';
import { idParams, nameSchema } from '../../lib/validation.ts';
import { getBalance } from '../hosting/balance.ts';
import { contains, hasPhone, listQuery, PAGE_SIZE, person } from './shared.ts';

const STATUSES = ['approved', 'pending', 'rejected', 'none', 'blocked', 'admin'] as const;
const byStatus: Record<(typeof STATUSES)[number], () => SQL> = {
  approved: () => eq(verifications.status, 'approved'),
  pending: () => eq(verifications.status, 'pending'),
  rejected: () => eq(verifications.status, 'rejected'),
  none: () => isNull(verifications.status),
  blocked: () => isNotNull(users.blockedAt),
  admin: () => eq(users.role, 'admin'),
};

const row = {
  ...person,
  role: users.role,
  createdAt: users.createdAt,
  blockedAt: users.blockedAt,
  verification: sql<string>`coalesce(${verifications.status}::text, 'none')`,
  cars: sql<number>`(select count(*)::int from ${cars} where ${cars.ownerId} = ${users.id}
    and ${cars.deletedAt} is null)`,
  rentals: sql<number>`(select count(*)::int from ${rentals} where ${rentals.renterId} = ${users.id})`,
};

export const adminUserRoutes = Router();

adminUserRoutes.get('/', async (req, res) => {
  const { q, page, status } = listQuery.extend({ status: z.enum(STATUSES).optional() }).parse(req.query);
  const where = and(
    isNull(users.deletedAt),
    status && byStatus[status](),
    q ? or(contains(users.name, q), hasPhone(users.phone, q)) : undefined,
  );
  const [all, items] = await Promise.all([
    db
      .select({ id: users.id })
      .from(users)
      .leftJoin(verifications, eq(verifications.userId, users.id))
      .where(where),
    db
      .select(row)
      .from(users)
      .leftJoin(verifications, eq(verifications.userId, users.id))
      .where(where)
      .orderBy(desc(users.createdAt), users.id)
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);
  res.json({ total: all.length, pageSize: PAGE_SIZE, items });
});

adminUserRoutes.get('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const [found] = await db
    .select({ user: row, avatarFileId: users.avatarFileId, check: verifications })
    .from(users)
    .leftJoin(verifications, eq(verifications.userId, users.id))
    .where(and(eq(users.id, id), isNull(users.deletedAt)));
  if (!found) throw notFound();
  const { available, held } = await getBalance(id);
  res.json({
    ...found.user,
    avatarUrl: found.avatarFileId && fileUrl(found.avatarFileId),
    documents: found.check && { ...found.check, photos: fileUrls(found.check.photos) },
    balance: { available, held },
  });
});

adminUserRoutes.patch('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { name } = z.object({ name: nameSchema }).parse(req.body);
  const rows = await db
    .update(users)
    .set({ name })
    .where(and(eq(users.id, id), isNull(users.deletedAt)))
    .returning();
  if (!rows.length) throw notFound();
  live.tell(id, 'me');
  live.tellAdmins();
  res.status(204).end();
});

adminUserRoutes.post('/:id/block', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { blocked } = z.object({ blocked: z.boolean() }).parse(req.body);
  await db.transaction(async (tx) => {
    const [user] = await tx
      .update(users)
      .set({ blockedAt: blocked ? new Date() : null })
      .where(and(eq(users.id, id), isNull(users.deletedAt)))
      .returning();
    if (!user) throw notFound();
    if (user.role === 'admin') throw new ApiError(409, 'cannot-block-admin');
    if (!blocked) return;
    await tx.delete(sessions).where(eq(sessions.userId, id));
    await tx.update(cars).set({ paused: true }).where(eq(cars.ownerId, id));
  });
  if (blocked) {
    live.disconnect(id);
    live.tellEveryone('cars');
  }
  live.tellAdmins();
  res.status(204).end();
});
