import cors from 'cors';
import express, { Router } from 'express';
import helmet from 'helmet';

import { config } from './config.ts';
import { errorHandler, notFound } from './lib/errors.ts';
import { limitRequests, MINUTE } from './lib/limits.ts';
import { readUser } from './lib/session.ts';
import { adminRoutes } from './modules/admin/index.ts';
import { authRoutes } from './modules/auth.ts';
import { carRoutes } from './modules/cars.ts';
import { chargerRoutes } from './modules/chargers.ts';
import { driverRoutes } from './modules/driver/routes.ts';
import { fileRoutes } from './modules/files.ts';
import { hostingRoutes } from './modules/hosting/routes.ts';
import { meRoutes } from './modules/me.ts';
import { rentalRoutes } from './modules/rentals/routes.ts';
import { settingsRoutes } from './modules/settings/routes.ts';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS }));
  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  const v1 = Router();
  app.use('/v1', limitRequests(MINUTE, 600));
  app.use(['/v1/admin/settings', '/v1/admin/taxi'], express.json({ limit: '1mb' }));
  app.use('/v1', express.json({ limit: '64kb' }), v1);
  v1.use('/auth', limitRequests(15 * MINUTE, 100), authRoutes);
  v1.use(readUser);
  v1.use('/me', meRoutes);
  v1.use('/settings', settingsRoutes);
  v1.use('/cars', carRoutes);
  v1.use('/chargers', chargerRoutes);
  v1.use('/rentals', rentalRoutes);
  v1.use('/hosting', hostingRoutes);
  v1.use('/driver', driverRoutes);
  v1.use('/files', fileRoutes);
  v1.use('/admin', adminRoutes);

  app.use(() => {
    throw notFound();
  });
  app.use(errorHandler);
  return app;
}
