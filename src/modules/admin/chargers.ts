import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
import { Router } from 'express';
import { z } from 'zod';

import { db } from '../../db/client.ts';
import { type Connector, chargers } from '../../db/schema.ts';
import { notFound } from '../../lib/errors.ts';
import { live } from '../../lib/live.ts';

const MINUTE = 60_000;
const text = z.object({
  ka: z.string().trim().min(2).max(120),
  en: z.string().trim().min(2).max(120),
  ru: z.string().trim().min(2).max(120),
});
const chargerSchema = z.object({
  name: text,
  address: text,
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  powerKw: z.number().int().min(1).max(1000),
  pricePerKwh: z.number().min(0).max(100),
  connectors: z
    .array(
      z.object({
        type: z.enum(['CCS2', 'Type 2', 'CHAdeMO', 'GB/T']),
        status: z.enum(['available', 'busy', 'offline']),
        /** Until a busy connector becomes free. */
        minutes: z.number().int().min(1).max(1440).nullish(),
      }),
    )
    .min(1)
    .max(12)
    .refine((list) => list.every(({ status, minutes }) => status !== 'busy' || minutes)),
});

function toRow({ connectors, ...rest }: z.infer<typeof chargerSchema>, before: Connector[] = []) {
  const now = Date.now();
  return {
    ...rest,
    connectors: connectors.map(({ type, status, minutes }, index): Connector => {
      const id = String(index + 1);
      if (status !== 'busy') return { id, type, state: { status } };
      const old = before[index]?.state;
      // The car that is charging already keeps its start, so the progress does not jump back.
      const startedAt = old?.status === 'busy' && old.endsAt > now ? old.startedAt : now;
      return { id, type, state: { status, startedAt, endsAt: now + minutes! * MINUTE } };
    }),
  };
}

const announce = () => {
  live.tellEveryone('chargers');
  live.tellAdmins();
};

export const adminChargerRoutes = Router();

adminChargerRoutes.post('/', async (req, res) => {
  const id = randomUUID();
  await db.insert(chargers).values({ id, ...toRow(chargerSchema.parse(req.body)) });
  announce();
  res.status(201).json({ id });
});

adminChargerRoutes.put('/:id', async (req, res) => {
  const values = chargerSchema.parse(req.body);
  const [before] = await db.select().from(chargers).where(eq(chargers.id, req.params.id));
  if (!before) throw notFound();
  await db.update(chargers).set(toRow(values, before.connectors)).where(eq(chargers.id, before.id));
  announce();
  res.status(204).end();
});

adminChargerRoutes.delete('/:id', async (req, res) => {
  const rows = await db.delete(chargers).where(eq(chargers.id, req.params.id)).returning();
  if (!rows.length) throw notFound();
  announce();
  res.status(204).end();
});
