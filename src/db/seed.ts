import { z } from 'zod';

import { config } from '../config.ts';
import { passwordSchema, phoneSchema } from '../lib/validation.ts';
import { closeDb } from './client.ts';
import { ensureUser } from './seed-data.ts';

/** Creates the first admin of a real database. While developing, the server adds demo data by itself. */
if (!config.DATABASE_URL) throw new Error('Set DATABASE_URL first. Without it, `npm run dev` is enough.');
const env = z
  .object({
    ADMIN_NAME: z.string().min(2),
    ADMIN_PHONE: phoneSchema,
    ADMIN_PASSWORD: passwordSchema.min(10),
  })
  .parse(process.env);
await ensureUser({ name: env.ADMIN_NAME, phone: env.ADMIN_PHONE, password: env.ADMIN_PASSWORD }, 'admin');
console.log('The admin account is ready.');
await closeDb();
