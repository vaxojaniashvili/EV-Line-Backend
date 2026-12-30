import { and, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { type RequestHandler, Router } from 'express';
import { z } from 'zod';

import { db, type Db } from '../../db/client.ts';
import { taxiEarnings, taxiImports, users } from '../../db/schema.ts';
import { ApiError, notFound } from '../../lib/errors.ts';
import { live } from '../../lib/live.ts';
import { idParams } from '../../lib/validation.ts';
import { collectRent } from '../driver/rent.ts';
import { getBalance, taxiCredit } from '../hosting/balance.ts';
import { listQuery, PAGE_SIZE, person } from './shared.ts';

const money = z.number().min(-1_000_000).max(1_000_000);
const toTetri = (gel: number) => Math.round(gel * 100);
const cleanPhone = (text: string) => text.replace(/\D/g, '').replace(/^(00)?995(?=\d{9}$)/, '');
const today = () => new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString().slice(0, 10);

const importSchema = z
  .object({
    provider: z.enum(['bolt', 'yandex']),
    from: z.iso.date(),
    to: z.iso.date(),
    rows: z
      .array(
        z.object({
          name: z.string().trim().max(120),
          phone: z.string().max(40).transform(cleanPhone),
          orders: z.number().int().min(0).max(100_000).nullable(),
          net: money,
          commission: money.transform(Math.abs),
          cash: money.transform(Math.abs),
        }),
      )
      .min(1)
      .max(2000),
  })
  .refine(({ from, to }) => from <= to && to <= today(), { path: ['to'] });
type Import = z.infer<typeof importSchema>;
type Row = Import['rows'][number];

function mergeByPhone(rows: Row[]) {
  const merged = new Map<string, Row>();
  for (const [index, row] of rows.entries()) {
    const key = row.phone || `row-${index}`;
    const before = merged.get(key);
    merged.set(
      key,
      before
        ? {
            ...before,
            orders:
              before.orders === null && row.orders === null ? null : (before.orders ?? 0) + (row.orders ?? 0),
            net: before.net + row.net,
            commission: before.commission + row.commission,
            cash: before.cash + row.cash,
          }
        : row,
    );
  }
  return [...merged.values()];
}

async function matchRows(tx: Db, { provider, from, to, rows }: Import, lock = false) {
  const merged = mergeByPhone(rows);
  const phones = merged.flatMap(({ phone }) => (phone ? [phone] : []));
  const query = tx
    .select(person)
    .from(users)
    .where(and(inArray(users.phone, phones), isNull(users.deletedAt)))
    .orderBy(users.id);
  const found = phones.length ? await (lock ? query.for('update') : query) : [];
  const taken = found.length
    ? await tx
        .select({ userId: taxiEarnings.userId })
        .from(taxiEarnings)
        .innerJoin(taxiImports, eq(taxiImports.id, taxiEarnings.importId))
        .where(
          and(
            eq(taxiImports.provider, provider),
            lte(taxiImports.fromDay, to),
            gte(taxiImports.toDay, from),
            inArray(
              taxiEarnings.userId,
              found.map(({ id }) => id),
            ),
          ),
        )
    : [];
  return merged.map((row) => {
    const user = found.find(({ phone }) => phone === row.phone) ?? null;
    const exists = taken.some(({ userId }) => userId === user?.id);
    const status = !user ? ('unknown' as const) : exists ? ('exists' as const) : ('ready' as const);
    return { ...row, user, status };
  });
}

export const previewTaxi: RequestHandler = async (req, res) => {
  res.json(await matchRows(db, importSchema.parse(req.body)));
};

const totals = {
  drivers: sql<number>`count(${taxiEarnings.id})::int`,
  net: sql<number>`coalesce(sum(${taxiEarnings.netTetri}), 0)::float8 / 100`,
  cash: sql<number>`coalesce(sum(${taxiEarnings.cashTetri}), 0)::float8 / 100`,
};

const announce = (ids: string[]) => {
  for (const id of ids) live.tell(id, 'earnings', 'balance');
  live.tellAdmins();
};

export const adminTaxiRoutes = Router();

adminTaxiRoutes.get('/', async (req, res) => {
  const { page } = listQuery.parse(req.query);
  const [total, items] = await Promise.all([
    db.$count(taxiImports),
    db
      .select({
        id: taxiImports.id,
        provider: taxiImports.provider,
        from: taxiImports.fromDay,
        to: taxiImports.toDay,
        receivedAt: taxiImports.receivedAt,
        createdAt: taxiImports.createdAt,
        ...totals,
      })
      .from(taxiImports)
      .leftJoin(taxiEarnings, eq(taxiEarnings.importId, taxiImports.id))
      .groupBy(taxiImports.id)
      .orderBy(desc(taxiImports.createdAt), taxiImports.id)
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);
  res.json({ total, pageSize: PAGE_SIZE, items });
});

adminTaxiRoutes.get('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const [source] = await db.select().from(taxiImports).where(eq(taxiImports.id, id));
  if (!source) throw notFound();
  const rows = await db
    .select({ earning: taxiEarnings, user: person })
    .from(taxiEarnings)
    .innerJoin(users, eq(users.id, taxiEarnings.userId))
    .where(eq(taxiEarnings.importId, id))
    .orderBy(desc(taxiEarnings.netTetri));
  res.json({
    id,
    provider: source.provider,
    from: source.fromDay,
    to: source.toDay,
    receivedAt: source.receivedAt,
    createdAt: source.createdAt,
    rows: rows.map(({ earning, user }) => ({
      id: earning.id,
      user,
      orders: earning.orders,
      net: earning.netTetri / 100,
      commission: earning.commissionTetri / 100,
      cash: earning.cashTetri / 100,
      credit: taxiCredit(earning) / 100,
    })),
  });
});

adminTaxiRoutes.post('/', async (req, res) => {
  const input = importSchema.parse(req.body);
  const { id, userIds } = await db.transaction(async (tx) => {
    const ready = (await matchRows(tx, input, true)).filter(({ status }) => status === 'ready');
    if (!ready.length) throw new ApiError(409, 'nothing-to-import');
    const [source] = await tx
      .insert(taxiImports)
      .values({ provider: input.provider, fromDay: input.from, toDay: input.to })
      .returning();
    await tx.insert(taxiEarnings).values(
      ready.map(({ user, orders, net, commission, cash }) => ({
        importId: source!.id,
        userId: user!.id,
        orders,
        netTetri: toTetri(net),
        commissionTetri: toTetri(commission),
        cashTetri: toTetri(cash),
      })),
    );
    return { id: source!.id, userIds: ready.map(({ user }) => user!.id) };
  });
  announce(userIds);
  res.status(201).json({ id });
});

adminTaxiRoutes.post('/:id/received', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const { received } = z.object({ received: z.boolean() }).parse(req.body);
  const userIds = await db.transaction(async (tx) => {
    const rows = await tx.select().from(taxiEarnings).where(eq(taxiEarnings.importId, id));
    const ids = rows.map(({ userId }) => userId);
    if (!ids.length) throw notFound();
    await tx
      .select({ id: users.id })
      .from(users)
      .where(inArray(users.id, ids))
      .orderBy(users.id)
      .for('update');
    await tx
      .update(taxiImports)
      .set({ receivedAt: received ? new Date() : null })
      .where(eq(taxiImports.id, id));
    if (!received)
      for (const row of rows)
        if (taxiCredit(row) > 0 && (await getBalance(row.userId, tx)).available < 0)
          throw new ApiError(409, 'already-spent');
    return ids;
  });
  if (received) for (const userId of userIds) await collectRent(userId);
  announce(userIds);
  res.status(204).end();
});

adminTaxiRoutes.delete('/:id', async (req, res) => {
  const { id } = idParams.parse(req.params);
  const userIds = await db.transaction(async (tx) => {
    const [source] = await tx.select().from(taxiImports).where(eq(taxiImports.id, id)).for('update');
    if (!source) throw notFound();
    if (source.receivedAt) throw new ApiError(409, 'already-received');
    const rows = await tx.delete(taxiEarnings).where(eq(taxiEarnings.importId, id)).returning();
    await tx.delete(taxiImports).where(eq(taxiImports.id, id));
    return rows.map(({ userId }) => userId);
  });
  announce(userIds);
  res.status(204).end();
});
