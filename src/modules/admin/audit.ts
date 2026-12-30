import { desc, eq } from 'drizzle-orm';
import { type Request, type RequestHandler, Router } from 'express';

import { db } from '../../db/client.ts';
import { adminActions, users } from '../../db/schema.ts';
import { logError } from '../../lib/errors.ts';
import { currentUser } from '../../lib/session.ts';
import { listQuery, PAGE_SIZE } from './shared.ts';

const MAX_TEXT = 500;
const shorten = (_key: string, value: unknown) =>
  typeof value === 'string' && value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value;
const detailsOf = (req: Request) => (req.body ? JSON.parse(JSON.stringify(req.body, shorten)) : null);

const CHOICES = ['status', 'paid', 'blocked', 'paused', 'featured', 'received', 'autoPay', 'mark'];
function choiceOf(details: unknown) {
  const values = (details ?? {}) as Record<string, unknown>;
  const key = CHOICES.find((name) => ['string', 'boolean'].includes(typeof values[name]));
  return key ? `${key}:${values[key]}` : null;
}

async function complete(id: string, status: number, req: Request) {
  try {
    await db
      .update(adminActions)
      .set({ status, details: detailsOf(req) })
      .where(eq(adminActions.id, id));
  } catch (error) {
    logError(error);
  }
}

export const recordAction: RequestHandler = async (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const [row] = await db
    .insert(adminActions)
    .values({
      adminId: currentUser(res).id,
      action: `${req.method} ${req.originalUrl.replace(/^\/v1|\?.*$/g, '')}`.slice(0, 200),
      details: detailsOf(req),
    })
    .returning({ id: adminActions.id });
  res.once('finish', () => void complete(row!.id, res.statusCode, req));
  next();
};

export const actionRoutes = Router();

actionRoutes.get('/', async (req, res) => {
  const { page } = listQuery.parse(req.query);
  const [total, items] = await Promise.all([
    db.$count(adminActions),
    db
      .select({
        id: adminActions.id,
        action: adminActions.action,
        details: adminActions.details,
        status: adminActions.status,
        createdAt: adminActions.createdAt,
        admin: users.name,
      })
      .from(adminActions)
      .innerJoin(users, eq(users.id, adminActions.adminId))
      .orderBy(desc(adminActions.createdAt), adminActions.id)
      .limit(PAGE_SIZE)
      .offset((page - 1) * PAGE_SIZE),
  ]);
  res.json({
    total,
    pageSize: PAGE_SIZE,
    items: items.map(({ details, ...item }) => ({ ...item, choice: choiceOf(details) })),
  });
});
