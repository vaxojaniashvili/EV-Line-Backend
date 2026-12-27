import { randomInt } from 'node:crypto';

import { and, eq, gt, isNotNull, lt, sql } from 'drizzle-orm';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';

import { config } from '../config.ts';
import { db } from '../db/client.ts';
import { passwordResets, sessions, users } from '../db/schema.ts';
import { checkPassword, hashPassword, newToken, sha256 } from '../lib/crypto.ts';
import { ApiError, isUniqueViolation } from '../lib/errors.ts';
import { live } from '../lib/live.ts';
import { bearerToken, createSession } from '../lib/session.ts';
import { sendSms } from '../lib/sms.ts';
import { passwordSchema, phoneSchema } from '../lib/validation.ts';
import { userDto } from './me.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 4 digits are easy to guess, so both the guesses and the number of codes are limited. */
const CODE = { validFor: 5 * MINUTE, attempts: 5, resendAfter: MINUTE, perDay: 5 };
const RESET_TOKEN_VALID_FOR = 10 * MINUTE;

const name = z.string().trim().min(2).max(80);
const loginSchema = z.object({ phone: phoneSchema, password: z.string().max(200) });
const code = z.string().regex(/^\d{4}$/);
const onlyPhoneSchema = z.object({ phone: phoneSchema });
const registerSchema = z.object({ name, phone: phoneSchema, password: passwordSchema, code });
const codeSchema = z.object({ phone: phoneSchema, code });
const resetSchema = z.object({ resetToken: z.string().min(1).max(200), password: passwordSchema });

const tooMany = () => new ApiError(429, 'too-many-attempts');

/** Compared against when the phone is unknown, so the answer takes the same time. */
const decoyHash = await hashPassword(newToken());

const failedLogins = rateLimit({
  windowMs: 15 * MINUTE,
  limit: 20,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => String(req.body?.phone),
  handler: () => {
    throw tooMany();
  },
});

/** Told only to somebody who knows the password or has the phone. */
const blocked = () => new ApiError(403, 'blocked');
const phoneTaken = () => new ApiError(409, 'phone-taken');
const isRegistered = async (phone: string) => (await db.$count(users, eq(users.phone, phone))) > 0;

/** Saves a new code for the phone and sends it. With `send: false` only the limits are counted. */
async function issueCode(phone: string, { send }: { send: boolean }) {
  const newCode = config.OTP_FIXED_CODE || String(randomInt(10_000)).padStart(4, '0');
  const now = new Date();
  await db.transaction(async (tx) => {
    const [last] = await tx
      .select()
      .from(passwordResets)
      .where(eq(passwordResets.phone, phone))
      .for('update');
    if (last && now.getTime() - last.sentAt.getTime() < CODE.resendAfter) {
      throw new ApiError(429, 'code-already-sent');
    }
    const sameDay = last && now.getTime() - last.windowStartedAt.getTime() < DAY;
    if (sameDay && last.sentCount >= CODE.perDay) throw tooMany();
    const values = {
      codeHash: sha256(`${phone}:${newCode}`),
      attempts: 0,
      expiresAt: new Date(now.getTime() + CODE.validFor),
      sentAt: now,
      sentCount: sameDay ? last.sentCount + 1 : 1,
      windowStartedAt: sameDay ? last.windowStartedAt : now,
      resetTokenHash: null,
    };
    await tx
      .insert(passwordResets)
      .values({ phone, ...values })
      .onConflictDoUpdate({ target: passwordResets.phone, set: values });
  });
  if (!send) return;
  try {
    await sendSms(phone, `EV Line: ${newCode}`);
  } catch (error) {
    // Nothing arrived, so the person may try again at once.
    await db
      .update(passwordResets)
      .set({ sentAt: new Date(0) })
      .where(eq(passwordResets.phone, phone));
    throw error;
  }
}

/** Throws when the code is wrong, old, or was guessed too many times. */
async function checkCode(phone: string, typed: string) {
  // Counting and checking the limit in one statement leaves no gap for parallel guesses.
  const [row] = await db
    .update(passwordResets)
    .set({ attempts: sql`${passwordResets.attempts} + 1` })
    .where(
      and(
        eq(passwordResets.phone, phone),
        isNotNull(passwordResets.codeHash),
        lt(passwordResets.attempts, CODE.attempts),
        gt(passwordResets.expiresAt, new Date()),
      ),
    )
    .returning();
  if (row?.codeHash !== sha256(`${phone}:${typed}`)) throw new ApiError(400, 'invalid-code');
}

export const authRoutes = Router();

authRoutes.post('/register/code', async (req, res) => {
  const { phone } = onlyPhoneSchema.parse(req.body);
  if (await isRegistered(phone)) throw phoneTaken();
  await issueCode(phone, { send: true });
  res.status(204).end();
});

/** The code proves that the phone belongs to the person. */
authRoutes.post('/register', async (req, res) => {
  const { password, code: typed, ...values } = registerSchema.parse(req.body);
  if (await isRegistered(values.phone)) throw phoneTaken();
  await checkCode(values.phone, typed);
  const passwordHash = await hashPassword(password);
  try {
    const user = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({ ...values, passwordHash })
        .returning();
      await tx.update(passwordResets).set({ codeHash: null }).where(eq(passwordResets.phone, values.phone));
      return created!;
    });
    live.tellAdmins();
    res.status(201).json({ token: await createSession(user.id), user: await userDto(user) });
  } catch (error) {
    if (isUniqueViolation(error)) throw phoneTaken();
    throw error;
  }
});

authRoutes.post('/login', failedLogins, async (req, res) => {
  const { phone, password } = loginSchema.parse(req.body);
  const [user] = await db.select().from(users).where(eq(users.phone, phone));
  const correct = await checkPassword(password, user?.passwordHash ?? decoyHash);
  if (!user || !correct) throw new ApiError(401, 'wrong-login');
  if (user.blockedAt) throw blocked();
  res.json({ token: await createSession(user.id), user: await userDto(user) });
});

authRoutes.post('/logout', async (req, res) => {
  const token = bearerToken(req);
  if (token) await db.delete(sessions).where(eq(sessions.tokenHash, sha256(token)));
  res.status(204).end();
});

authRoutes.post('/password/code', async (req, res) => {
  const { phone } = onlyPhoneSchema.parse(req.body);
  // The answer is the same for unknown phones.
  await issueCode(phone, { send: await isRegistered(phone) });
  res.status(204).end();
});

authRoutes.post('/password/verify', async (req, res) => {
  const { phone, code: typed } = codeSchema.parse(req.body);
  await checkCode(phone, typed);
  const resetToken = newToken();
  await db
    .update(passwordResets)
    .set({
      codeHash: null,
      resetTokenHash: sha256(resetToken),
      expiresAt: new Date(Date.now() + RESET_TOKEN_VALID_FOR),
    })
    .where(eq(passwordResets.phone, phone));
  res.json({ resetToken });
});

/** Signs the person out everywhere else and returns a new session. */
authRoutes.post('/password/reset', async (req, res) => {
  const { resetToken, password } = resetSchema.parse(req.body);
  const passwordHash = await hashPassword(password);
  const result = await db.transaction(async (tx) => {
    const [reset] = await tx
      .update(passwordResets)
      .set({ resetTokenHash: null })
      .where(
        and(eq(passwordResets.resetTokenHash, sha256(resetToken)), gt(passwordResets.expiresAt, new Date())),
      )
      .returning();
    if (!reset) return null;
    const [user] = await tx
      .update(users)
      .set({ passwordHash })
      .where(eq(users.phone, reset.phone))
      .returning();
    if (!user) return null;
    if (user.blockedAt) throw blocked();
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    return { user, token: await createSession(user.id, tx) };
  });
  if (!result) throw new ApiError(400, 'invalid-token');
  live.disconnect(result.user.id);
  res.json({ token: result.token, user: await userDto(result.user) });
});
