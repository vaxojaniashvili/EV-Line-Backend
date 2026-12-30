import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../db/client.ts';
import {
  cars,
  favorites,
  fines,
  passwordResets,
  rentals,
  sessions,
  users,
  verifications,
} from '../db/schema.ts';
import { ApiError, isUniqueViolation, notFound } from '../lib/errors.ts';
import { acceptPhotos, deleteFiles, fileUrl, pickPhotos, readUpload, withSavedPhotos } from '../lib/files.ts';
import { live } from '../lib/live.ts';
import { currentUser, requireUser, type User } from '../lib/session.ts';
import { checkPassword, newToken } from '../lib/crypto.ts';
import { limitRequests, MINUTE } from '../lib/limits.ts';
import { idParams, nameSchema } from '../lib/validation.ts';
import { getBalance } from './hosting/balance.ts';
import { settingsChanged } from './rentals/service.ts';
import { readSettings, reasonTexts } from './settings/store.ts';

const LICENSE = ['licenseFront', 'licenseBack'];
const IDENTITY = {
  idCard: { required: [...LICENSE, 'idFront', 'idBack'], optional: [] },
  passport: { required: [...LICENSE, 'passportPage'], optional: ['idp'] },
} satisfies Record<string, { required: string[]; optional: string[] }>;
const DOCUMENT_SLOTS = [...LICENSE, 'idFront', 'idBack', 'passportPage', 'idp'];

export async function userDto(user: User) {
  const [check] = await db.select().from(verifications).where(eq(verifications.userId, user.id));
  const { rejectReasons } = await readSettings();
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    role: user.role,
    avatarUrl: user.avatarFileId && fileUrl(user.avatarFileId),
    verification: {
      status: check?.status ?? 'none',
      reason: reasonTexts(rejectReasons.documents, check?.reason ?? null),
    },
  };
}

export const meRoutes = Router();
meRoutes.use(requireUser);

meRoutes.get('/', async (_req, res) => {
  res.json(await userDto(currentUser(res)));
});

meRoutes.patch('/', async (req, res) => {
  const values = z.object({ name: nameSchema }).parse(req.body);
  const checked = and(
    eq(verifications.userId, currentUser(res).id),
    inArray(verifications.status, ['pending', 'approved']),
  );
  if (await db.$count(verifications, checked)) throw new ApiError(409, 'name-locked');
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

meRoutes.post('/verification', acceptPhotos(DOCUMENT_SLOTS), async (req, res) => {
  const user = currentUser(res);
  const upload = readUpload(req);
  const { identity, rules } = z
    .object({
      identity: z.enum(['idCard', 'passport']),
      rules: z.object({ minAge: z.number(), minExperience: z.number() }),
    })
    .parse(upload.data);
  const { renter } = await readSettings();
  if (rules.minAge !== renter.minAge || rules.minExperience !== renter.minExperience) throw settingsChanged();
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
      confirmedRules: rules,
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

meRoutes.delete('/', limitRequests(15 * MINUTE, 10), async (req, res) => {
  const user = currentUser(res);
  const { password } = z.object({ password: z.string().max(200) }).parse(req.body);
  if (user.role === 'admin') throw new ApiError(403, 'forbidden');
  if (!(await checkPassword(password, user.passwordHash))) throw new ApiError(400, 'wrong-password');

  const oldFiles = await db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for('update');
    const mine = await tx
      .select()
      .from(cars)
      .where(and(eq(cars.ownerId, user.id), isNull(cars.deletedAt)))
      .for('update');
    const carIds = mine.map(({ id }) => id);
    const involved = or(
      eq(rentals.renterId, user.id),
      carIds.length ? inArray(rentals.carId, carIds) : undefined,
    );
    const open = inArray(rentals.status, ['pending', 'confirmed', 'active']);
    if (await tx.$count(rentals, and(involved, open))) throw new ApiError(409, 'account-has-bookings');
    const { available, held, withdrawals } = await getBalance(user.id, tx);
    const waiting = withdrawals.some(({ status }) => status === 'pending');
    const { minWithdrawal } = await readSettings(tx);
    if (available >= minWithdrawal || held > 0 || waiting) throw new ApiError(409, 'account-has-money');
    const unpaidFines = and(eq(fines.driverId, user.id), isNull(fines.paidAt), isNull(fines.cancelledAt));
    if (available < 0 || (await tx.$count(fines, unpaidFines))) throw new ApiError(409, 'account-has-debt');

    const [check] = await tx.delete(verifications).where(eq(verifications.userId, user.id)).returning();
    for (const { id } of mine) {
      await tx
        .update(cars)
        .set({ paused: true, deletedAt: new Date(), documents: {} })
        .where(eq(cars.id, id));
    }
    await tx.delete(favorites).where(eq(favorites.userId, user.id));
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    await tx.delete(passwordResets).where(eq(passwordResets.phone, user.phone));
    await tx
      .update(users)
      .set({
        name: 'წაშლილი ანგარიში',
        phone: `deleted-${user.id}`,
        passwordHash: newToken(),
        avatarFileId: null,
        blockedAt: new Date(),
        deletedAt: new Date(),
      })
      .where(eq(users.id, user.id));
    return [
      ...(user.avatarFileId ? [user.avatarFileId] : []),
      ...Object.values(check?.photos ?? {}),
      ...mine.flatMap(({ documents }) => Object.values(documents)),
    ];
  });
  await deleteFiles(oldFiles);
  live.tellEveryone('cars');
  live.tellAdmins();
  res.status(204).end();
  live.disconnect(user.id);
});
