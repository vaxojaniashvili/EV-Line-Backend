import { z } from 'zod';

const list = z
  .string()
  .default('')
  .transform((text) =>
    text
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
  );

export const isLocal = (url: string) => !url || /[@/](localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url);

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().default(4000),
    DATABASE_URL: z.string().default(''),
    DATA_DIR: z.string().default('.data/db'),
    STORAGE_DIR: z.string().default('.data/files'),
    COMMISSION_PERCENT: z.coerce.number().int().min(0).max(100).default(15),
    OTP_FIXED_CODE: z
      .string()
      .regex(/^(\d{6})?$/)
      .optional(),
    SEED_DEMO: z.stringbool().default(false),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    CORS_ORIGINS: list,
  })
  .refine((env) => env.NODE_ENV !== 'production' || !env.OTP_FIXED_CODE, {
    message: 'OTP_FIXED_CODE must be empty in production: anyone could reset any password',
  })
  .refine((env) => env.NODE_ENV !== 'production' || !env.SEED_DEMO, {
    message: 'SEED_DEMO must be off in production: the demo passwords are known',
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.DATABASE_URL, {
    message: 'DATABASE_URL is required in production',
  })
  .refine(
    (env) =>
      env.NODE_ENV !== 'production' || isLocal(env.DATABASE_URL) || /[?&]sslmode=/.test(env.DATABASE_URL),
    {
      message: 'DATABASE_URL must end with ?sslmode=verify-full, or the data travels unprotected',
    },
  );

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error(`Wrong settings:\n${z.prettifyError(parsed.error)}`);
  process.exit(1);
}

export const config = parsed.data;
export const isProduction = config.NODE_ENV === 'production';
