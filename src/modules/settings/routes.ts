import { and, isNull, sql } from 'drizzle-orm';
import { Router } from 'express';

import { db } from '../../db/client.ts';
import { cars } from '../../db/schema.ts';
import { ApiError } from '../../lib/errors.ts';
import { acceptPhotos, deleteFiles, pickPhotos, readUpload, withSavedPhotos } from '../../lib/files.ts';
import { live } from '../../lib/live.ts';
import { currentUser } from '../../lib/session.ts';
import { settingsSchema } from './schema.ts';
import { adminSettings, publicSettings, readSettings, writeSettings } from './store.ts';

const announce = () => {
  live.tellEveryone('settings');
  live.tellAdmins();
};

export const settingsRoutes = Router();

settingsRoutes.get('/', async (_req, res) => {
  res.json(publicSettings(await readSettings()));
});

export const adminSettingsRoutes = Router();

adminSettingsRoutes.get('/', async (_req, res) => {
  res.json(adminSettings(await readSettings()));
});

adminSettingsRoutes.put('/', async (req, res) => {
  const data = settingsSchema.parse(req.body);
  const before = await readSettings();
  const kept = new Set(data.pickupPoints.map(({ id }) => id));
  for (const { id } of before.pickupPoints) {
    if (kept.has(id)) continue;
    const inUse = sql`${cars.pickupIds} @> ${JSON.stringify([id])}::jsonb`;
    if (await db.$count(cars, and(isNull(cars.deletedAt), inUse))) throw new ApiError(409, 'pickup-in-use');
  }
  await writeSettings({ data });
  announce();
  res.status(204).end();
});

adminSettingsRoutes.put('/promo-image', acceptPhotos(['image']), async (req, res) => {
  const photos = pickPhotos(readUpload(req).photos, ['image']);
  const { promoFileId } = await readSettings();
  await withSavedPhotos(currentUser(res).id, photos, false, ({ image }) =>
    writeSettings({ promoFileId: image! }),
  );
  if (promoFileId) await deleteFiles([promoFileId]);
  announce();
  res.status(204).end();
});

adminSettingsRoutes.delete('/promo-image', async (_req, res) => {
  const { promoFileId } = await readSettings();
  await writeSettings({ promoFileId: null });
  if (promoFileId) await deleteFiles([promoFileId]);
  announce();
  res.status(204).end();
});
