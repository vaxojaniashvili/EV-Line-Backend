import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as h from './helpers.ts';
import { call } from './helpers.ts';

/** Connects like the app does and remembers the news. */
async function connect(token: string | null) {
  const socket = new WebSocket(`${h.base.replace('http', 'ws')}/v1/live`);
  const news: string[] = [];
  const closed = new Promise<number>((resolve) => socket.addEventListener('close', (e) => resolve(e.code)));
  await new Promise<void>((resolve) => {
    socket.addEventListener('open', () => socket.send(JSON.stringify({ token })));
    socket.addEventListener('message', (event) => {
      news.push(...JSON.parse(String(event.data)).topics);
      resolve();
    });
    socket.addEventListener('close', () => resolve());
  });
  /** What arrived since the last call. */
  const take = async () => {
    await new Promise((resolve) => setTimeout(resolve, 60));
    return [...new Set(news.splice(0))].sort();
  };
  return { socket, take, closed };
}

test('an admin decision reaches the person at once, and nobody else', async () => {
  const [user, other, admin] = [await h.newUser(), await h.newUser(), await h.newAdmin()];
  const [mine, others, guest, panel] = await Promise.all(
    [user.token, other.token, null, admin.token].map(connect),
  );
  const documents = h.form(['licenseFront', 'licenseBack', 'passportPage'], { identity: 'passport' });
  assert.equal((await call('POST', '/me/verification', user.token, documents)).status, 201);
  assert.deepEqual(await panel!.take(), ['admin']);
  await mine!.take();
  await call('POST', `/admin/verifications/${user.id}`, admin.token, { status: 'approved' });
  assert.deepEqual(await mine!.take(), ['me']);
  assert.deepEqual(await others!.take(), []);
  assert.deepEqual(await guest!.take(), []);
});

test('a car and its booking are announced to both sides', async () => {
  const [owner, renter, admin] = [await h.newUser(), await h.verifiedUser(), await h.newAdmin()];
  const [ownerSide, renterSide, guest] = await Promise.all([owner.token, renter.token, null].map(connect));
  const carId = await h.publishedCar(owner.token, admin.token);
  assert.deepEqual(await ownerSide!.take(), ['cars', 'listings']);
  assert.deepEqual(await guest!.take(), ['cars']);
  await renterSide!.take();

  const { body } = await h.book(renter.token, carId);
  assert.deepEqual(await ownerSide!.take(), ['balance', 'requests']);
  await renterSide!.take();
  await h.answer(owner.token, body.id, 'confirmed');
  assert.deepEqual(await renterSide!.take(), ['rentals']);
  assert.deepEqual(await guest!.take(), []);
});

test('a dead token is refused, and a password change disconnects', async () => {
  assert.equal(await (await connect('wrong')).closed, 4401);
  const { phone, token } = await h.newUser();
  const { closed } = await connect(token);
  await h.skipCodeWait(phone);
  await call('POST', '/auth/password/code', undefined, { phone });
  const { body } = await call('POST', '/auth/password/verify', undefined, { phone, code: '1234' });
  await call('POST', '/auth/password/reset', undefined, { resetToken: body.resetToken, password: 'secret2' });
  assert.equal(await closed, 4401);
});
