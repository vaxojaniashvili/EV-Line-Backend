import { Router } from 'express';

import { db } from '../db/client.ts';
import { chargers } from '../db/schema.ts';

/** Occupancy is whatever the table says. Live values need a connection to the stations (OCPP). */
export const chargerRoutes = Router();

chargerRoutes.get('/', async (_req, res) => {
  res.json(await db.select().from(chargers).orderBy(chargers.id));
});
