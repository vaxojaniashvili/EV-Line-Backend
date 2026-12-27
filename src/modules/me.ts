import { and, eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../db/client.ts';
import { cars, favorites, users, verifications } from '../db/schema.ts';
import { ApiError, isUniqueViolation, notFound } from '../lib/errors.ts';
import { acceptPhotos, deleteFiles, fileUrl, pickPhotos, readUpload, withSavedPhotos } from '../lib/files.ts';
import { live } from '../lib/live.ts';
import { currentUser, requireUser, type User } from '../lib/session.ts';
import { idParams } from '../lib/validation.ts';

const LICENSE = ['licenseFront', 'licenseBack'];
const IDENTITY = {
  idCard: { required: [...LICENSE, 'idFront', 'idBack'], optional: [] },
  // The international permit is needed only when the licence is not in Latin letters.
  passport: { required: [...LICENSE, 'passportPage'], optional: ['idp'] },
} satisfies Record<string, { required: string[]; optional: string[] }>;
const DOCUMENT_SLOTS = [...LICENSE, 'idFront', 'idBack', 'passportPage', 'idp'];

export async function userDto(user: User) {
  const [check] = await db.select().from(verifications).where(eq(verifications.userId, user.id));
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    role: user.role,
    avatarUrl: user.avatarFileId && fileUrl(user.avatarFileId),
    verification: { status: check?.status ?? 'none', reason: check?.reason ?? null },
  };
}

export const meRoutes = Router();
meRoutes.use(requireUser);

meRoutes.get('/', async (_req, res) => {
  res.json(await userDto(currentUser(res)));
});

meRoutes.patch('/', async (req, res) => {
  const values = z.object({ name: z.string().trim().min(2).max(80) }).parse(req.body);
  const [user] = await db
    .update(users)
    .set(values)
    .where(eq(users.id, currentUser(res).id))
    .returning();
  live.tell(user!.id, 'me');
  live.tellAdmins();
  res.json(await userDto(user!));
});

meRoutes.put('/avatar', acceptPhotos(['avatar']), async (req, res) => {
  const { id, avatarFileId } = currentUser(res);
  const photos = pickPhotos(readUpload(req).photos, ['avatar']);
  const user = await withSavedPhotos(id, photos, false, async ({ avatar }) => {
    const [row] = await db.update(users).set({ avatarFileId: avatar }).where(eq(users.id, id)).returning();
    return row!;
  });
  if (avatarFileId) await deleteFiles([avatarFileId]);
  live.tell(id, 'me');
  res.json(await userDto(user));
});

/** Sends the driving licence and identity photos to the admin. */
meRoutes.post('/verification', acceptPhotos(DOCUMENT_SLOTS), async (req, res) => {
  const user = currentUser(res);
  const upload = readUpload(req);
  const { identity } = z.object({ identity: z.enum(['idCard', 'passport']) }).parse(upload.data);
  const photos = pickPhotos(upload.photos, IDENTITY[identity].required, IDENTITY[identity].optional);

  const mine = eq(verifications.userId, user.id);
  const [before] = await db.select().from(verifications).where(mine);
  if (before && before.status !== 'rejected') throw new ApiError(409, 'already-submitted');
  await withSavedPhotos(user.id, photos, true, async (ids) => {
    const values = {
      identity,
      photos: ids,
      status: 'pending' as const,
      reason: null,
      submittedAt: new Date(),
    };
    if (before) {
      const updated = await db
        .update(verifications)
        .set(values)
        .where(and(mine, eq(verifications.status, 'rejected')))
        .returning();
      if (!updated.length) throw new ApiError(409, 'already-submitted');
      return;
    }
    await db
      .insert(verifications)
      .values({ userId: user.id, ...values })
      .catch((error) => {
        throw isUniqueViolation(error) ? new ApiError(409, 'already-submitted') : error;
      });
  });
  if (before) await deleteFiles(Object.values(before.photos));
  live.tell(user.id, 'me');
  live.tellAdmins();
  res.status(201).json(await userDto(user));
});

meRoutes.get('/favorites', async (_req, res) => {
  const rows = await db
    .select()
    .from(favorites)
    .where(eq(favorites.userId, currentUser(res).id));
  res.json(rows.map(({ carId }) => carId));
});

meRoutes.put('/favorites/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  if (!(await db.$count(cars, eq(cars.id, id)))) throw notFound();
  await db
    .insert(favorites)
    .values({ userId: currentUser(res).id, carId: id })
    .onConflictDoNothing();
  res.status(204).end();
});

meRoutes.delete('/favorites/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  await db.delete(favorites).where(and(eq(favorites.userId, currentUser(res).id), eq(favorites.carId, id)));
  res.status(204).end();
});
