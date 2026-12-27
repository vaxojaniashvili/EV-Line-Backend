import { and, eq, gt, isNull } from 'drizzle-orm';
import type { Request, RequestHandler, Response } from 'express';

import { db, type Db } from '../db/client.ts';
import { sessions, users } from '../db/schema.ts';
import { newToken, sha256 } from './crypto.ts';
import { ApiError } from './errors.ts';

const SESSION_DAYS = 90;
export type User = typeof users.$inferSelect;

export async function createSession(userId: string, tx: Db = db) {
  const token = newToken();
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  await tx.insert(sessions).values({ tokenHash: sha256(token), userId, expiresAt });
  return token;
}

export const bearerToken = (req: Request) => req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];

export async function findSession(token: string): Promise<User | undefined> {
  const [row] = await db
    .select({ user: users })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(eq(sessions.tokenHash, sha256(token)), gt(sessions.expiresAt, new Date()), isNull(users.blockedAt)),
    );
  return row?.user;
}

/** Finds out who is asking. Guests pass through, but a dead token is reported so the app can sign out. */
export const readUser: RequestHandler = async (req, res, next) => {
  const token = bearerToken(req);
  if (token) {
    const user = await findSession(token);
    if (!user) throw new ApiError(401, 'signed-out');
    res.locals.user = user;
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
