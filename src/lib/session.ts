import { and, eq, gt, isNull, lt, ne, or } from 'drizzle-orm';
import type { Request, RequestHandler, Response } from 'express';

import { db, type Db } from '../db/client.ts';
import { passwordResets, sessions, users } from '../db/schema.ts';
import { newToken, sha256 } from './crypto.ts';
import { ApiError } from './errors.ts';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LIFETIME = {
  user: { total: 90 * DAY, idle: 30 * DAY },
  admin: { total: 7 * DAY, idle: 12 * HOUR },
};
const TOUCH_EVERY = 5 * 60 * 1000;

export type User = typeof users.$inferSelect;
const ago = (time: number) => new Date(Date.now() - time);

export async function createSession({ id: userId, role }: Pick<User, 'id' | 'role'>, tx: Db = db) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + LIFETIME[role].total);
  await tx.insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt });
  return token;
}

export const bearerToken = (req: Request) => req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];

export async function findSession(token: string) {
  const tokenHash = sha256(token);
  const [row] = await db
    .select({ user: users, session: sessions })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, tokenHash),
        gt(sessions.expiresAt, new Date()),
        gt(sessions.lastUsedAt, ago(LIFETIME.user.idle)),
        or(ne(users.role, 'admin'), gt(sessions.lastUsedAt, ago(LIFETIME.admin.idle))),
        isNull(users.blockedAt),
      ),
    );
  if (row && row.session.lastUsedAt < ago(TOUCH_EVERY)) {
    await db.update(sessions).set({ lastUsedAt: new Date() }).where(eq(sessions.tokenHash, tokenHash));
  }
  return row;
}

export async function cleanSessions() {
  await db
    .delete(sessions)
    .where(or(lt(sessions.expiresAt, new Date()), lt(sessions.lastUsedAt, ago(LIFETIME.user.idle))));
  await db.delete(passwordResets).where(lt(passwordResets.sentAt, ago(2 * DAY)));
}

export const readUser: RequestHandler = async (req, res, next) => {
  const token = bearerToken(req);
  if (token) {
    const found = await findSession(token);
    if (!found) throw new ApiError(401, 'signed-out');
    res.locals.user = found.user;
  }
  next();
};

export const optionalUser = (res: Response) => res.locals.user as User | undefined;

export function currentUser(res: Response) {
  const user = optionalUser(res);
  if (!user) throw new ApiError(401, 'signed-out');
  return user;
}

export const requireUser: RequestHandler = (_req, res, next) => {
  currentUser(res);
  next();
};

export const requireAdmin: RequestHandler = (_req, res, next) => {
  if (currentUser(res).role !== 'admin') throw new ApiError(403, 'forbidden');
  next();
};
