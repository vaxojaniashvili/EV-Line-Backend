import { randomInt } from 'node:crypto';

import { and, eq, gt, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { type Request, Router } from 'express';
import { z } from 'zod';

import { config } from '../config.ts';
import { db } from '../db/client.ts';
import { passwordResets, sessions, users } from '../db/schema.ts';
import { checkPassword, hashPassword, newToken, sha256 } from '../lib/crypto.ts';
import { ApiError, isUniqueViolation } from '../lib/errors.ts';
import { addressOf, limitFailures, limitRequests, MINUTE } from '../lib/limits.ts';
import { live } from '../lib/live.ts';
import { bearerToken, createSession } from '../lib/session.ts';
import { sendSms } from '../lib/sms.ts';
import { nameSchema, passwordSchema, phoneSchema } from '../lib/validation.ts';
import { userDto } from './me.ts';
import { needsTerms, readSettings } from './settings/store.ts';

const DAY = 24 * 60 * MINUTE;
const CODE = { validFor: 5 * MINUTE, attempts: 5, resendAfter: MINUTE, perDay: 5 };
const RESET_TOKEN_VALID_FOR = 10 * MINUTE;

const loginSchema = z.object({ phone: phoneSchema, password: z.string().max(200) });
const code = z.string().regex(/^\d{6}$/);
const onlyPhoneSchema = z.object({ phone: phoneSchema });
const registerSchema = z.object({
  name: nameSchema,
  phone: phoneSchema,
  password: passwordSchema,
  code,
  acceptedTerms: z.boolean().default(false),
});
const codeSchema = z.object({ phone: phoneSchema, code });
const resetSchema = z.object({ resetToken: z.string().min(1).max(200), password: passwordSchema });

const tooMany = () => new ApiError(429, 'too-many-attempts');

const decoyHash = await hashPassword(newToken());

const phoneOf = (req: Request) => String(req.body?.phone);
const wrongFromHere = limitFailures(15 * MINUTE, 10, (req) => `${addressOf(req)} ${phoneOf(req)}`);
const wrongFromAnywhere = limitFailures(60 * MINUTE, 40, phoneOf);
const codeRequests = limitRequests(15 * MINUTE, 20);

const blocked = () => new ApiError(403, 'blocked');
const phoneTaken = () => new ApiError(409, 'phone-taken');
const isRegistered = async (phone: string) => (await db.$count(users, eq(users.phone, phone))) > 0;

async function issueCode(phone: string, { send }: { send: boolean }) {
  const newCode = config.OTP_FIXED_CODE || String(randomInt(1_000_000)).padStart(6, '0');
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
    await db
      .update(passwordResets)
      .set({ sentAt: new Date(0) })
      .where(eq(passwordResets.phone, phone));
    throw error;
  }
}

async function checkCode(phone: string, typed: string) {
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

authRoutes.post('/register/code', codeRequests, async (req, res) => {
  const { phone } = onlyPhoneSchema.parse(req.body);
  if (await isRegistered(phone)) throw phoneTaken();
  await issueCode(phone, { send: true });
  res.status(204).end();
});

authRoutes.post('/register', async (req, res) => {
  const { password, code: typed, acceptedTerms, ...values } = registerSchema.parse(req.body);
  if (!acceptedTerms && needsTerms(await readSettings())) throw new ApiError(400, 'terms-required');
  if (await isRegistered(values.phone)) throw phoneTaken();
  await checkCode(values.phone, typed);
  const passwordHash = await hashPassword(password);
  try {
    const user = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(users)
        .values({ ...values, passwordHash, termsAcceptedAt: acceptedTerms ? new Date() : null })
        .returning();
      await tx.update(passwordResets).set({ codeHash: null }).where(eq(passwordResets.phone, values.phone));
      return created!;
    });
    live.tellAdmins();
    res.status(201).json({ token: await createSession(user), user: await userDto(user) });
  } catch (error) {
    if (isUniqueViolation(error)) throw phoneTaken();
    throw error;
  }
});

authRoutes.post('/login', wrongFromHere, wrongFromAnywhere, async (req, res) => {
  const { phone, password } = loginSchema.parse(req.body);
  const [user] = await db.select().from(users).where(eq(users.phone, phone));
  const correct = await checkPassword(password, user?.passwordHash ?? decoyHash);
  if (!user || !correct) throw new ApiError(401, 'wrong-login');
  if (user.blockedAt) throw blocked();
  res.json({ token: await createSession(user), user: await userDto(user) });
});

authRoutes.post('/logout', async (req, res) => {
  const token = bearerToken(req);
  if (token) {
    const tokenHash = sha256(token);
    await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
    live.disconnectSession(tokenHash);
  }
  res.status(204).end();
});

authRoutes.post('/password/code', codeRequests, async (req, res) => {
  const { phone } = onlyPhoneSchema.parse(req.body);
  const mayReset = await db.$count(users, and(eq(users.phone, phone), ne(users.role, 'admin')));
  await issueCode(phone, { send: mayReset > 0 });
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
      .where(and(eq(users.phone, reset.phone), ne(users.role, 'admin')))
      .returning();
    if (!user) return null;
    if (user.blockedAt) throw blocked();
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    return { user, token: await createSession(user, tx) };
  });
  if (!result) throw new ApiError(400, 'invalid-token');
  live.disconnect(result.user.id);
  res.json({ token: result.token, user: await userDto(result.user) });
});
