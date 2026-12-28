import assert from 'node:assert/strict';
import { test } from 'node:test';

import sharp from 'sharp';

import { base, call, db, form, image, newAdmin, newUser, schema, skipCodeWait } from './helpers.ts';

const { cleanSessions } = await import('../src/lib/session.ts');

test('register, sign in, sign out', async () => {
  const user = await newUser('Nino');
  const me = await call('GET', '/me', user.token);
  assert.equal(me.body.name, 'Nino');
  assert.equal(me.body.verification.status, 'none');
  assert.ok(!JSON.stringify(me.body).includes('assword'));

  const again = { name: 'Other', phone: user.phone, password: 'secret123', code: '123456' };
  assert.equal((await call('POST', '/auth/register', undefined, again)).code, 'phone-taken');
  const wrong = await call('POST', '/auth/login', undefined, { phone: user.phone, password: 'nope' });
  assert.deepEqual([wrong.status, wrong.code], [401, 'wrong-login']);
  assert.equal((await call('POST', '/auth/logout', user.token)).status, 204);
  assert.equal((await call('GET', '/me', user.token)).status, 401);
});

test('an account needs the code from the phone', async () => {
  const account = { name: 'Nika', phone: '599333444', password: 'secret123' };
  const register = (code?: string) => call('POST', '/auth/register', undefined, { ...account, code });
  assert.equal((await register()).code, 'invalid-input');
  assert.equal((await register('123456')).code, 'invalid-code', 'no code was sent yet');
  const send = () => call('POST', '/auth/register/code', undefined, { phone: account.phone });
  assert.equal((await send()).status, 204);
  assert.equal((await send()).code, 'code-already-sent');
  assert.equal((await register('999999')).code, 'invalid-code');
  assert.equal((await register('123456')).status, 201);
  assert.equal((await send()).code, 'phone-taken');
});

test('nobody becomes an admin by asking', async () => {
  const account = { name: 'Sly', phone: '599111222', password: 'secret123', role: 'admin', code: '123456' };
  await call('POST', '/auth/register/code', undefined, account);
  const { body } = await call('POST', '/auth/register', undefined, account);
  assert.equal(body.user.role, 'user');
  await call('PATCH', '/me', body.token, { name: 'Sly', role: 'admin' });
  assert.equal((await call('GET', '/admin/cars', body.token)).status, 403);
  assert.equal((await call('GET', '/admin/cars')).status, 401);
});

test('password reset by code', async () => {
  const user = await newUser();
  const { phone } = user;
  await skipCodeWait(phone);
  assert.equal((await call('POST', '/auth/password/code', undefined, { phone })).status, 204);
  assert.equal((await call('POST', '/auth/password/code', undefined, { phone })).code, 'code-already-sent');
  const wrong = await call('POST', '/auth/password/verify', undefined, { phone, code: '999999' });
  assert.equal(wrong.code, 'invalid-code');
  const { body } = await call('POST', '/auth/password/verify', undefined, { phone, code: '123456' });
  const change = { resetToken: body.resetToken, password: 'brand-new' };
  const done = await call('POST', '/auth/password/reset', undefined, change);
  assert.equal(done.status, 200);
  assert.equal((await call('GET', '/me', done.body.token)).status, 200);
  assert.equal((await call('GET', '/me', user.token)).status, 401, 'old sessions end');
  assert.equal((await call('POST', '/auth/password/reset', undefined, change)).code, 'invalid-token');
  const login = (password: string) => call('POST', '/auth/login', undefined, { phone, password });
  assert.equal((await login('brand-new')).status, 200);
  assert.equal((await login('secret123')).status, 401);
});

test('the code stops working after five guesses, also parallel ones', async () => {
  const { phone } = await newUser();
  await skipCodeWait(phone);
  await call('POST', '/auth/password/code', undefined, { phone });
  const guess = (code: string) => call('POST', '/auth/password/verify', undefined, { phone, code });
  await Promise.all(['000001', '000002', '000003', '000004', '000005'].map(guess));
  assert.equal((await guess('123456')).code, 'invalid-code');
});

test('an unknown phone gets the same answer', async () => {
  const { status } = await call('POST', '/auth/password/code', undefined, { phone: '599000000' });
  assert.equal(status, 204);
});

test('an admin cannot be taken over by SMS', async () => {
  const admin = await newAdmin();
  const { phone } = (await call('GET', '/me', admin.token)).body;
  assert.equal((await call('POST', '/auth/password/code', undefined, { phone })).status, 204);
  const { body } = await call('POST', '/auth/password/verify', undefined, { phone, code: '123456' });
  const change = { resetToken: body.resetToken, password: 'brand-new' };
  assert.equal((await call('POST', '/auth/password/reset', undefined, change)).code, 'invalid-token');
  assert.equal((await call('GET', '/me', admin.token)).status, 200);
});

test('unused sessions end, an admin much sooner', async () => {
  const [user, admin] = [await newUser(), await newAdmin()];
  const unusedFor = (hours: number) =>
    db.update(schema.sessions).set({ lastUsedAt: new Date(Date.now() - hours * 3_600_000) });
  const status = async (token: string) => (await call('GET', '/me', token)).status;
  await unusedFor(11);
  assert.deepEqual([await status(user.token), await status(admin.token)], [200, 200]);
  await unusedFor(13);
  assert.deepEqual([await status(user.token), await status(admin.token)], [200, 401]);
  await unusedFor(24 * 31);
  assert.equal(await status(user.token), 401);
  await cleanSessions();
  assert.equal(await db.$count(schema.sessions), 0);
});

test('short passwords are refused', async () => {
  const account = { name: 'Nika', phone: '599333445', password: 'secret1', code: '123456' };
  assert.equal((await call('POST', '/auth/register', undefined, account)).code, 'invalid-input');
});

test('too many wrong passwords are blocked', async () => {
  const { phone } = await newUser();
  const wrong = { phone, password: 'wrong' };
  await Promise.all(Array.from({ length: 10 }, () => call('POST', '/auth/login', undefined, wrong)));
  assert.equal((await call('POST', '/auth/login', undefined, wrong)).status, 429);
});

test('documents are private and an admin decides', async () => {
  const [user, stranger, admin] = [await newUser(), await newUser(), await newAdmin()];
  const slots = ['licenseFront', 'licenseBack', 'idFront', 'idBack'];
  const send = (list: string[]) =>
    call(
      'POST',
      '/me/verification',
      user.token,
      form(list, { identity: 'idCard', rules: { minAge: 21, minExperience: 1 } }),
    );
  assert.equal((await send(slots.slice(1))).code, 'photos-missing');
  assert.equal((await send(slots)).body.verification.status, 'pending');
  assert.equal((await send(slots)).code, 'already-submitted');

  const waiting = await call('GET', '/admin/verifications', admin.token);
  const url = waiting.body.items[0].photos.idFront.replace('/v1', '');
  assert.equal((await call('GET', url)).status, 404);
  assert.equal((await call('GET', url, stranger.token)).status, 404);
  assert.equal((await call('GET', url, user.token)).status, 200);
  assert.equal((await call('GET', url, admin.token)).status, 200);

  const decide = (status: string, reason?: string) =>
    call('POST', `/admin/verifications/${user.id}`, admin.token, { status, reason });
  assert.equal((await decide('rejected', 'Blurry')).status, 204);
  const { verification } = (await call('GET', '/me', user.token)).body;
  assert.deepEqual(verification, {
    status: 'rejected',
    reason: { ka: 'Blurry', en: 'Blurry', ru: 'Blurry' },
  });
  assert.equal((await send(slots)).body.verification.status, 'pending');
  assert.equal((await call('GET', url, user.token)).status, 404, 'old photos are deleted');
  assert.equal((await decide('approved')).status, 204);
  assert.equal((await decide('approved')).code, 'already-reviewed');
  assert.equal((await decide('rejected', 'Expired')).status, 204, 'an approval can be taken back');
  assert.equal((await decide('rejected')).code, 'already-reviewed');
});

test('photos are checked and lose their GPS position', async () => {
  const user = await newUser();
  assert.ok((await sharp(image).metadata()).exif, 'the test photo has hidden data');
  const bad = form(['avatar'], undefined, Buffer.from('<script>alert(1)</script>'));
  assert.equal((await call('PUT', '/me/avatar', user.token, bad)).code, 'invalid-image');
  const { body } = await call('PUT', '/me/avatar', user.token, form(['avatar']));
  const photo = await fetch(base + body.avatarUrl);
  assert.equal(photo.headers.get('content-type'), 'image/webp');
  const metadata = await sharp(Buffer.from(await photo.arrayBuffer())).metadata();
  assert.equal(metadata.exif, undefined);
});

test('bad requests get clear errors', async () => {
  const { token } = await newUser();
  assert.equal((await call('GET', '/health')).status, 200);
  assert.equal((await call('GET', '/nothing')).code, 'not-found');
  assert.equal((await call('GET', '/cars/abc')).code, 'invalid-input');
  assert.equal((await call('GET', '/files/..%2f..%2fpackage.json')).code, 'invalid-input');
  assert.equal((await call('PUT', '/me/avatar', token, form(['other']))).code, 'invalid-files');
  const broken = await fetch(`${base}/v1/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  assert.equal(broken.status, 400);
});
