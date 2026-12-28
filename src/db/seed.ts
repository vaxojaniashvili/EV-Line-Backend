import { z } from 'zod';

import { config } from '../config.ts';
import { passwordSchema, phoneSchema } from '../lib/validation.ts';
import { closeDb } from './client.ts';
import { setAdmin } from './seed-data.ts';

if (!config.DATABASE_URL) throw new Error('Set DATABASE_URL first. Without it, `npm run dev` is enough.');
const env = z
  .object({
    ADMIN_NAME: z.string().min(2),
    ADMIN_PHONE: phoneSchema,
    ADMIN_PASSWORD: passwordSchema.min(12),
  })
  .parse(process.env);
await setAdmin({ name: env.ADMIN_NAME, phone: env.ADMIN_PHONE, password: env.ADMIN_PASSWORD });
console.log('The admin account is ready.');
await closeDb();
