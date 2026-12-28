import { Router } from 'express';

import { db } from '../db/client.ts';
import { chargers } from '../db/schema.ts';

export const chargerRoutes = Router();

chargerRoutes.get('/', async (_req, res) => {
  res.json(await db.select().from(chargers).orderBy(chargers.id));
});
