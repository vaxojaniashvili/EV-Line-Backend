import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import type { Settings } from '../modules/settings/schema.ts';

const id = () => uuid().primaryKey().defaultRandom();
const time = () => timestamp({ withTimezone: true });
const createdAt = () => time().notNull().defaultNow();

export type LocalizedText = { ka: string; en: string; ru: string };
export type Place = { latitude: number; longitude: number; address: string };
export type FileMap = Record<string, string>;
export type PickupPoint = {
  id: string;
  name: LocalizedText;
  address: LocalizedText;
  position: { latitude: number; longitude: number } | null;
};
export type PriceTerms = {
  pricePerDay: number;
  extras: { id: string; name: LocalizedText; pricePerDay: number }[];
  discounts: { days: number; percent: number }[];
};
export type ConnectorState =
  { status: 'available' } | { status: 'offline' } | { status: 'busy'; startedAt: number; endsAt: number };
export type Connector = { id: string; type: 'CCS2' | 'Type 2' | 'CHAdeMO' | 'GB/T'; state: ConnectorState };

export const roleEnum = pgEnum('role', ['user', 'admin']);
export const reviewEnum = pgEnum('review_status', ['pending', 'approved', 'rejected']);
export const fuelEnum = pgEnum('fuel', ['electric', 'hybrid']);
export const rentalEnum = pgEnum('rental_status', [
  'pending',
  'confirmed',
  'declined',
  'cancelled',
  'active',
  'completed',
]);
export const withdrawalEnum = pgEnum('withdrawal_status', ['pending', 'paid', 'rejected']);

export const users = pgTable('users', {
  id: id(),
  name: text().notNull(),
  phone: text().notNull().unique(),
  passwordHash: text().notNull(),
  role: roleEnum().notNull().default('user'),
  avatarFileId: uuid(),
  blockedAt: time(),
  termsAcceptedAt: time(),
  deletedAt: time(),
  createdAt: createdAt(),
});

export const sessions = pgTable(
  'sessions',
  {
    tokenHash: text().primaryKey(),
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    expiresAt: time().notNull(),
    createdAt: createdAt(),
    lastUsedAt: time().notNull().defaultNow(),
  },
  (t) => [index().on(t.userId), index().on(t.expiresAt)],
);

export const passwordResets = pgTable('password_resets', {
  phone: text().primaryKey(),
  codeHash: text(),
  attempts: integer().notNull().default(0),
  expiresAt: time().notNull(),
  sentAt: time().notNull(),
  sentCount: integer().notNull().default(1),
  windowStartedAt: time().notNull(),
  resetTokenHash: text(),
});

export const files = pgTable('files', {
  id: id(),
  ownerId: uuid()
    .notNull()
    .references(() => users.id),
  isPrivate: boolean().notNull(),
  createdAt: createdAt(),
});

export const verifications = pgTable('verifications', {
  userId: uuid()
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  status: reviewEnum().notNull().default('pending'),
  identity: text({ enum: ['idCard', 'passport'] }).notNull(),
  photos: jsonb().$type<FileMap>().notNull(),
  reason: text(),
  confirmedRules: jsonb().$type<{ minAge: number; minExperience: number }>(),
  submittedAt: createdAt(),
  reviewedAt: time(),
});

export const cars = pgTable(
  'cars',
  {
    id: id(),
    ownerId: uuid()
      .notNull()
      .references(() => users.id),
    status: reviewEnum().notNull().default('pending'),
    rejectReason: text(),
    paused: boolean().notNull().default(false),
    brand: text().notNull(),
    model: text().notNull(),
    year: integer().notNull(),
    plate: text().notNull(),
    fuel: fuelEnum().notNull(),
    categories: jsonb().$type<string[]>().notNull(),
    seats: integer().notNull(),
    rangeKm: integer().notNull(),
    acceleration: doublePrecision(),
    horsepower: integer(),
    pricePerDay: integer().notNull(),
    featured: boolean().notNull().default(false),
    featuredAt: time(),
    features: jsonb().$type<string[]>().notNull().default([]),
    description: jsonb().$type<LocalizedText>().notNull(),
    place: jsonb().$type<Place>(),
    pickupIds: jsonb().$type<string[]>(),
    agreedPercent: integer(),
    photos: jsonb().$type<FileMap>().notNull(),
    isPhoto: boolean().notNull().default(true),
    documents: jsonb().$type<FileMap>().notNull().default({}),
    deletedAt: time(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.ownerId),
    index().on(t.status),
    uniqueIndex()
      .on(t.plate)
      .where(sql`${t.status} <> 'rejected' and ${t.deletedAt} is null`),
  ],
);

export const favorites = pgTable(
  'favorites',
  {
    userId: uuid()
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    carId: uuid()
      .notNull()
      .references(() => cars.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.carId] })],
);

export const rentals = pgTable(
  'rentals',
  {
    id: id(),
    carId: uuid()
      .notNull()
      .references(() => cars.id),
    renterId: uuid()
      .notNull()
      .references(() => users.id),
    status: rentalEnum().notNull().default('pending'),
    startsAt: time().notNull(),
    endsAt: time().notNull(),
    days: integer().notNull(),
    extras: jsonb().$type<string[]>().notNull(),
    pickupId: text().notNull(),
    place: jsonb().$type<Place>(),
    pickup: jsonb().$type<PickupPoint>(),
    deliveryAddress: text(),
    priceTerms: jsonb().$type<PriceTerms>(),
    total: integer().notNull(),
    paidAmount: integer().notNull().default(0),
    dailyRate: integer().notNull(),
    commissionPercent: integer().notNull(),
    locked: boolean().notNull().default(true),
    pickedUpAt: time(),
    returnedAt: time(),
    pickupPhotos: jsonb().$type<FileMap>(),
    returnPhotos: jsonb().$type<FileMap>(),
    cancelRequest: reviewEnum(),
    autoPay: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.carId, t.status), index().on(t.renterId)],
);

export const withdrawals = pgTable(
  'withdrawals',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    amount: integer().notNull(),
    iban: text().notNull(),
    status: withdrawalEnum().notNull().default('pending'),
    createdAt: createdAt(),
    reviewedAt: time(),
  },
  (t) => [index().on(t.userId)],
);

export const taxiImports = pgTable('taxi_imports', {
  id: id(),
  provider: text({ enum: ['bolt', 'yandex'] }).notNull(),
  fromDay: date().notNull(),
  toDay: date().notNull(),
  receivedAt: time(),
  createdAt: createdAt(),
});

export const taxiEarnings = pgTable(
  'taxi_earnings',
  {
    id: id(),
    importId: uuid()
      .notNull()
      .references(() => taxiImports.id, { onDelete: 'cascade' }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    orders: integer(),
    netTetri: integer().notNull(),
    commissionTetri: integer().notNull(),
    cashTetri: integer().notNull(),
  },
  (t) => [uniqueIndex().on(t.importId, t.userId), index().on(t.userId)],
);

export const fines = pgTable(
  'fines',
  {
    id: id(),
    driverId: uuid()
      .notNull()
      .references(() => users.id),
    plate: text().notNull(),
    violation: text().notNull(),
    amount: integer().notNull(),
    occurredAt: time().notNull(),
    dueAt: time(),
    photos: jsonb().$type<FileMap>().notNull().default({}),
    paidAt: time(),
    settledAt: time(),
    cancelledAt: time(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.driverId), index().on(t.createdAt)],
);

export const balancePayments = pgTable(
  'balance_payments',
  {
    id: id(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    amount: integer().notNull(),
    rentalId: uuid().references(() => rentals.id),
    fineId: uuid().references(() => fines.id),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId), index().on(t.rentalId), uniqueIndex().on(t.fineId)],
);

export const chargers = pgTable('chargers', {
  id: text().primaryKey(),
  name: jsonb().$type<LocalizedText>().notNull(),
  address: jsonb().$type<LocalizedText>().notNull(),
  latitude: doublePrecision().notNull(),
  longitude: doublePrecision().notNull(),
  powerKw: integer().notNull(),
  pricePerKwh: doublePrecision().notNull(),
  connectors: jsonb().$type<Connector[]>().notNull(),
  note: jsonb().$type<LocalizedText>(),
});

export const settings = pgTable('settings', {
  id: integer().primaryKey(),
  data: jsonb().$type<Partial<Settings>>().notNull(),
  promoFileId: uuid(),
  updatedAt: time().notNull().defaultNow(),
});

export const adminActions = pgTable(
  'admin_actions',
  {
    id: id(),
    adminId: uuid()
      .notNull()
      .references(() => users.id),
    action: text().notNull(),
    details: jsonb(),
    status: integer(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.createdAt)],
);
