import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { cars, fines, rentals, users } from '../../db/schema.ts';
import { ApiError } from '../../lib/errors.ts';
import { acceptPhotos, fileUrls, pickPhotos, readUpload, withSavedPhotos } from '../../lib/files.ts';
import { live } from '../../lib/live.ts';
import { idParams, phoneSchema } from '../../lib/validation.ts';
import { carFields } from '../hosting/car-fields.ts';
import { contains, hasPhone, listQuery, PAGE_SIZE, person } from './shared.ts';

const STATUSES = ['unpaid', 'toSettle', 'settled', 'cancelled'] as const;
const byStatus = {
  unpaid: () => and(isNull(fines.paidAt), isNull(fines.cancelledAt)),
  toSettle: () => and(isNull(fines.settledAt), isNull(fines.cancelledAt)),
  settled: () => and(isNotNull(fines.settledAt), isNull(fines.cancelledAt)),
  cancelled: () => isNotNull(fines.cancelledAt),
};
export const finesToSettle = byStatus.toSettle;

const fineSchema = z.object({
  plate: carFields.plate,
  violation: z.string().trim().min(3).max(200),
  amount: z.number().int().min(1).max(100_000),
  occurredAt: z.iso
    .datetime({ offset: true })
    .transform((text) => new Date(text))
    .refine((time) => time <= new Date()),
  dueAt: z.iso
    .datetime({ offset: true })
    .transform((text) => new Date(text))
    .nullable(),
  phone: phoneSchema.nullable(),
});

async function findDriver({ plate, occurredAt, phone }: z.infer<typeof fineSchema>) {
  if (phone) {
    const [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.phone, phone), isNull(users.deletedAt)));
    if (!user) throw new ApiError(409, 'user-not-found');
    return user.id;
  }
  const at = occurredAt.toISOString();
  const [rental] = await db
    .select({ renterId: rentals.renterId })
    .from(rentals)
    .innerJoin(cars, eq(cars.id, rentals.carId))
    .where(
      and(
        eq(cars.plate, plate),
        inArray(rentals.status, ['active', 'completed']),
        sql`coalesce(${rentals.pickedUpAt}, ${rentals.startsAt}) <= ${at}`,
        sql`coalesce(${rentals.returnedAt}, 'infinity') >= ${at}`,
      ),
    )
    .orderBy(desc(rentals.startsAt))
    .limit(1);
  if (!rental) throw new ApiError(409, 'driver-not-found');
  return rental.renterId;
}

const announce = (driverId: string) => {
  live.tell(driverId, 'fines', 'balance');
  live.tellAdmins();
};

export const adminFineRoutes = Router();

adminFineRoutes.get('/', async (req, res) => {
  const { q, page, status } = listQuery.extend({ status: z.enum(STATUSES).optional() }).parse(req.query);
  const where = and(
    status && byStatus[status](),
    q ? or(contains(fines.plate, q), contains(users.name, q), hasPhone(users.phone, q)) : undefined,
  );
  const [all, rows] = await Promise.all([
    db.select({ id: fines.id }).from(fines).innerJoin(users, eq(users.id, fines.driverId)).where(where),
    db
      .select({ fine: fines, driver: person })
      .from(fines)
      .innerJoin(users, eq(users.id, fines.driverId))
      .where(where)
      .orderBy(desc(fines.createdAt), fines.id)
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);
  res.json({
    total: all.length,
    pageSize: PAGE_SIZE,
    items: rows.map(({ fine, driver }) => ({ ...fine, driver, photos: fileUrls(fine.photos) })),
  });
});

adminFineRoutes.post('/', acceptPhotos(['photo']), async (req, res) => {
  const upload = readUpload(req);
  const input = fineSchema.parse(upload.data);
  const driverId = await findDriver(input);
  const { phone: _phone, ...values } = input;
  const same = and(
    eq(fines.plate, values.plate),
    eq(fines.occurredAt, values.occurredAt),
    eq(fines.amount, values.amount),
    isNull(fines.cancelledAt),
  );
  if (await db.$count(fines, same)) throw new ApiError(409, 'fine-exists');
  const files = pickPhotos(upload.photos, [], ['photo']);
  const fine = await withSavedPhotos(driverId, files, true, async (photos) => {
    const [row] = await db
      .insert(fines)
      .values({ ...values, driverId, photos })
      .returning();
    return row!;
  });
  announce(driverId);
  res.status(201).json({ id: fine.id });
});

adminFineRoutes.post('/:id', async (req, res) => {
  const { mark } = z.object({ mark: z.enum(['paid', 'settled', 'cancelled']) }).parse(req.body);
  const now = new Date();
  const changes = {
    paid: { set: { paidAt: now }, when: isNull(fines.paidAt) },
    settled: { set: { settledAt: now }, when: isNull(fines.settledAt) },
    cancelled: { set: { cancelledAt: now }, when: undefined },
  }[mark];
  const [fine] = await db
    .update(fines)
    .set(changes.set)
    .where(and(eq(fines.id, idParams.parse(req.params).id), isNull(fines.cancelledAt), changes.when))
    .returning();
  if (!fine) throw new ApiError(409, 'already-answered');
  announce(fine.driverId);
  res.status(204).end();
});
