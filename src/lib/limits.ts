import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

import { config } from '../config.ts';
import { ApiError } from './errors.ts';
import { currentUser } from './session.ts';

export const MINUTE = 60_000;
const inTests = () => config.NODE_ENV === 'test';

export const addressOf = (req: Request) => ipKeyGenerator(req.ip ?? '');

export const limitRequests = (windowMs: number, limit: number) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    skip: inTests,
    handler: () => {
      throw new ApiError(429, 'too-many-requests');
    },
  });

export const limitFailures = (windowMs: number, limit: number, keyGenerator: (req: Request) => string) =>
  rateLimit({
    windowMs,
    limit,
    keyGenerator,
    skipSuccessfulRequests: true,
    handler: () => {
      throw new ApiError(429, 'too-many-attempts');
    },
  });

const uploadsPerPerson = rateLimit({
  windowMs: 10 * MINUTE,
  limit: 30,
  keyGenerator: (_req, res) => currentUser(res as never).id,
  skip: (_req, res) => inTests() || currentUser(res as never).role === 'admin',
  handler: () => {
    throw new ApiError(429, 'too-many-requests');
  },
});

const AT_ONCE = 2;
const running = new Map<string, number>();
const fewAtOnce: RequestHandler = (_req, res, next) => {
  const { id } = currentUser(res);
  const count = running.get(id) ?? 0;
  if (count >= AT_ONCE) throw new ApiError(429, 'too-many-requests');
  running.set(id, count + 1);
  res.once('close', () => {
    const left = running.get(id)! - 1;
    if (left) running.set(id, left);
    else running.delete(id);
  });
  next();
};

export const limitUploads = [uploadsPerPerson, fewAtOnce];
