import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { ExtractTablesWithRelations } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';

import { config } from '../config.ts';
import * as schema from './schema.ts';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema, ExtractTablesWithRelations<typeof schema>>;

const options = { schema, casing: 'snake_case' } as const;
const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

async function connect(): Promise<{ db: Db; close: () => Promise<void> }> {
  if (config.DATABASE_URL) {
    const [{ drizzle }, { migrate }, { default: pg }] = await Promise.all([
      import('drizzle-orm/node-postgres'),
      import('drizzle-orm/node-postgres/migrator'),
      import('pg'),
    ]);
    const pool = new pg.Pool({
      connectionString: config.DATABASE_URL,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 60_000,
      idle_in_transaction_session_timeout: 60_000,
    });
    pool.on('error', (error) => console.error('Database connection lost', error));
    const db = drizzle(pool, options);
    await migrate(db, { migrationsFolder });
    return { db, close: () => pool.end() };
  }
  const [{ drizzle }, { migrate }, { PGlite }] = await Promise.all([
    import('drizzle-orm/pglite'),
    import('drizzle-orm/pglite/migrator'),
    import('@electric-sql/pglite'),
  ]);
  if (config.DATA_DIR) mkdirSync(config.DATA_DIR, { recursive: true });
  const client = await PGlite.create(config.DATA_DIR || undefined);
  const db = drizzle(client, options);
  await migrate(db, { migrationsFolder });
  return { db, close: () => client.query('select 1').then(() => client.close()) };
}

export const { db, close: closeDb } = await connect();
