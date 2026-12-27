import cors from 'cors';
import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';

import { config } from './config.ts';
import { ApiError, errorHandler, notFound } from './lib/errors.ts';
import { readUser } from './lib/session.ts';
import { adminRoutes } from './modules/admin/index.ts';
import { authRoutes } from './modules/auth.ts';
import { carRoutes } from './modules/cars.ts';
import { chargerRoutes } from './modules/chargers.ts';
import { fileRoutes } from './modules/files.ts';
import { hostingRoutes } from './modules/hosting/routes.ts';
import { meRoutes } from './modules/me.ts';
import { rentalRoutes } from './modules/rentals/routes.ts';

const MINUTE = 60_000;

/** Counts requests per address, in memory. Several servers would need a shared store. */
const limit = (windowMs: number, max: number) =>
  rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    // The tests send everything from one address.
    skip: () => config.NODE_ENV === 'test',
    handler: () => {
      throw new ApiError(429, 'too-many-requests');
    },
  });

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS }));
  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Installed apps cannot be updated at once, so a breaking change goes to /v2 beside this one.
  const v1 = Router();
  app.use('/v1', limit(MINUTE, 600), express.json({ limit: '64kb' }), v1);
  // Before `readUser`: signing in must work even with a dead token on the phone.
  v1.use('/auth', limit(15 * MINUTE, 100), authRoutes);
  v1.use(readUser);
  v1.use('/me', meRoutes);
  v1.use('/cars', carRoutes);
  v1.use('/chargers', chargerRoutes);
  v1.use('/rentals', rentalRoutes);
  v1.use('/hosting', hostingRoutes);
  v1.use('/files', fileRoutes);
  v1.use('/admin', adminRoutes);

  app.use(() => {
    throw notFound();
  });
  app.use(errorHandler);
  return app;
}
