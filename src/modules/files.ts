import path from 'node:path';

import { and, eq, sql } from 'drizzle-orm';
import { Router } from 'express';

import { db } from '../db/client.ts';
import { cars, files, rentals } from '../db/schema.ts';
import { notFound } from '../lib/errors.ts';
import { filePath } from '../lib/files.ts';
import { optionalUser, type User } from '../lib/session.ts';
import { idParams } from '../lib/validation.ts';

/** Pickup and return photos are also shown to the car's owner. */
const isInspectionOfMyCar = (fileId: string, userId: string) =>
  db
    .select({ id: rentals.id })
    .from(rentals)
    .innerJoin(cars, eq(cars.id, rentals.carId))
    .where(
      and(
        eq(cars.ownerId, userId),
        sql`exists (
          select 1 from jsonb_each_text(coalesce(${rentals.pickupPhotos}, '{}') ) p where p.value = ${fileId}
          union all
          select 1 from jsonb_each_text(coalesce(${rentals.returnPhotos}, '{}') ) r where r.value = ${fileId}
        )`,
      ),
    )
    .limit(1)
    .then((rows) => rows.length > 0);

const mayOpen = async (file: typeof files.$inferSelect, user?: User) =>
  !file.isPrivate ||
  (user !== undefined &&
    (user.role === 'admin' || user.id === file.ownerId || (await isInspectionOfMyCar(file.id, user.id))));

export const fileRoutes = Router();

fileRoutes.get('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const [file] = await db.select().from(files).where(eq(files.id, id));
  // "Not found" also for forbidden files, so nobody learns that they exist.
  if (!file || !(await mayOpen(file, optionalUser(res)))) throw notFound();
  const { dir, base } = path.parse(filePath(id));
  res.set('Cache-Control', file.isPrivate ? 'private, no-store' : 'public, max-age=31536000, immutable');
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');
  res.sendFile(base, { root: dir, cacheControl: false });
});
