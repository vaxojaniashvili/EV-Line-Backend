import { readFile } from 'node:fs/promises';

import { eq } from 'drizzle-orm';

import { hashPassword } from '../lib/crypto.ts';
import { withSavedPhotos } from '../lib/files.ts';
import { db } from './client.ts';
import { DEMO_CARS, DEMO_CHARGERS } from './demo-data.ts';
import { cars, chargers, users, verifications } from './schema.ts';

export const DEMO_ADMIN = { name: 'EV Line', phone: '500000001', password: 'admin123' };
export const DEMO_USER = { name: 'ნინო ბერიძე', phone: '555123456', password: '123456' };

type Account = { name: string; phone: string; password: string };

/** Keeps the password of an account that already exists. */
export async function ensureUser({ password, ...values }: Account, role: 'user' | 'admin') {
  const [user] = await db
    .insert(users)
    .values({ ...values, role, passwordHash: await hashPassword(password) })
    .onConflictDoUpdate({ target: users.phone, set: { role } })
    .returning();
  return user!;
}

/** The made-up charging sessions end after some minutes. Each start begins them again, so some stay busy. */
export async function restartDemoSessions() {
  for (const { id, connectors } of DEMO_CHARGERS) {
    const [saved] = await db.select().from(chargers).where(eq(chargers.id, id));
    // Stations that an admin has changed keep their connectors.
    const same =
      saved?.connectors.map(({ type }) => type).join() === connectors.map(({ type }) => type).join();
    const ended =
      same && saved?.connectors.some(({ state }) => state.status === 'busy' && state.endsAt < Date.now());
    if (ended) await db.update(chargers).set({ connectors }).where(eq(chargers.id, id));
  }
}

/** Accounts, cars and stations to develop with. Added once, and later changes to them stay. */
export async function seedDemo() {
  if (await db.$count(users, eq(users.phone, DEMO_ADMIN.phone))) return restartDemoSessions();
  const user = await ensureUser(DEMO_USER, 'user');
  await db
    .insert(verifications)
    .values({ userId: user.id, status: 'approved', identity: 'idCard', photos: {} })
    .onConflictDoNothing();
  await db.insert(chargers).values(DEMO_CHARGERS).onConflictDoNothing();

  const admin = await ensureUser(DEMO_ADMIN, 'admin');
  for (const { image, ...car } of DEMO_CARS) {
    const front = await readFile(new URL(`../../seed/cars/${image}`, import.meta.url));
    await withSavedPhotos(admin.id, { front }, false, (photos) =>
      db.insert(cars).values({ ...car, ownerId: admin.id, status: 'approved', isPhoto: false, photos }),
    );
  }
  console.log(`Demo data added. User ${DEMO_USER.phone} / ${DEMO_USER.password}`);
  console.log(`                 Admin ${DEMO_ADMIN.phone} / ${DEMO_ADMIN.password}`);
}
