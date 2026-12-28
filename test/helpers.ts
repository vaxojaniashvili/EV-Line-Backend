import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after } from 'node:test';

import { eq } from 'drizzle-orm';
import sharp from 'sharp';

const storage = mkdtempSync(path.join(tmpdir(), 'ev-line-test-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? '',
  DATA_DIR: '',
  STORAGE_DIR: storage,
  OTP_FIXED_CODE: '123456',
  COMMISSION_PERCENT: '15',
});
const { createApp } = await import('../src/app.ts');
const { startLive } = await import('../src/lib/live.ts');
const { db, closeDb } = await import('../src/db/client.ts');
const { ensureUser } = await import('../src/db/seed-data.ts');
const { calculatePrice } = await import('../src/modules/rentals/pricing.ts');
export { db, eq };
export const schema = await import('../src/db/schema.ts');

const server = createApp().listen(0);
const stopLive = startLive(server);
await new Promise((resolve) => server.once('listening', resolve));
export const base = `http://localhost:${(server.address() as AddressInfo).port}`;

after(async () => {
  stopLive();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await closeDb();
  rmSync(storage, { recursive: true, force: true });
});

export type Result = { status: number; code?: string; body: any };

export async function call(method: string, url: string, token?: string, body?: unknown): Promise<Result> {
  const isForm = body instanceof FormData;
  const res = await fetch(url.startsWith('/health') ? base + url : `${base}/v1${url}`, {
    method,
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body !== undefined && !isForm && { 'Content-Type': 'application/json' }),
    },
    body: isForm ? body : body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  const json = res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
  return { status: res.status, code: json?.error?.code, body: json };
}

export const image = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#0A4630' } })
  .withExif({ IFD3: { GPSLatitude: '41/1 42/1 0/1', GPSLatitudeRef: 'N' } })
  .jpeg()
  .toBuffer();

export function form(slots: string[], data?: unknown, content: Buffer = image) {
  const result = new FormData();
  if (data) result.set('data', JSON.stringify(data));
  for (const slot of slots) result.set(slot, new Blob([new Uint8Array(content)]), `${slot}.jpg`);
  return result;
}

let nextPhone = 555000000;
export async function newUser(name = 'Test User') {
  const phone = String(nextPhone++);
  await call('POST', '/auth/register/code', undefined, { phone });
  const { status, body } = await call('POST', '/auth/register', undefined, {
    code: '123456',
    name,
    phone,
    password: 'secret123',
  });
  if (status !== 201) throw new Error(`register failed: ${JSON.stringify(body)}`);
  return { phone, token: body.token as string, id: body.user.id as string };
}

export const skipCodeWait = (phone: string) =>
  db
    .update(schema.passwordResets)
    .set({ sentAt: new Date(0) })
    .where(eq(schema.passwordResets.phone, phone));

export async function newAdmin() {
  const account = { name: 'Admin', phone: String(nextPhone++), password: 'secret123' };
  await ensureUser(account, 'admin');
  const { body } = await call('POST', '/auth/login', undefined, account);
  return { token: body.token as string, id: body.user.id as string };
}

export async function verifiedUser(name?: string) {
  const user = await newUser(name);
  await db
    .insert(schema.verifications)
    .values({ userId: user.id, status: 'approved', identity: 'idCard', photos: {} });
  return user;
}

let nextPlate = 100;
export const listing = (changes = {}) => ({
  brand: 'Tesla',
  model: 'Model 3',
  year: 2022,
  plate: `ab${nextPlate++}cd`,
  fuel: 'electric',
  body: 'sedan',
  seats: 5,
  rangeKm: 400,
  pricePerDay: 100,
  place: { latitude: 41.7, longitude: 44.8, address: 'Vake, Tbilisi' },
  description: 'Clean car',
  agreedPercent: 15,
  ...changes,
});
export const LISTING_FILES = ['front', 'back', 'side', 'interior', 'registration', 'identity'];
export const INSPECTION = ['front', 'back', 'left', 'right', 'dashboard'];

export async function publishedCar(ownerToken: string, adminToken: string, changes = {}) {
  const { body } = await call('POST', '/hosting/listings', ownerToken, form(LISTING_FILES, listing(changes)));
  await call('POST', `/admin/listings/${body.id}`, adminToken, { status: 'approved' });
  return body.id as string;
}

export async function book(
  token: string,
  carId: string,
  changes: { days?: number; [key: string]: unknown } = {},
) {
  const body = { carId, startOffset: 0, days: 3, extras: ['insurance'], ...changes };
  const [car] = await db.select().from(schema.cars).where(eq(schema.cars.id, carId));
  const { extras, discounts } = (await call('GET', '/settings')).body;
  const chosen = extras.filter(({ id }: { id: string }) => body.extras.includes(id));
  const terms = { pricePerDay: car!.pricePerDay, extras: chosen, discounts };
  const { total } = calculatePrice(terms, body.days);
  return call('POST', '/rentals', token, { total, ...body });
}
export const pay = (adminToken: string, id: string, paid = true) =>
  call('POST', `/admin/rentals/${id}/paid`, adminToken, { paid });
export const answer = (token: string, id: string, value: string) =>
  call('POST', `/hosting/requests/${id}/answer`, token, { answer: value });
export const inspect = (token: string, id: string, stage: string, slots = INSPECTION) =>
  call('POST', `/rentals/${id}/inspections/${stage}`, token, form(slots));
