import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as h from './helpers.ts';
import { call } from './helpers.ts';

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
  const documents = h.form(['licenseFront', 'licenseBack', 'passportPage'], {
    identity: 'passport',
    rules: { minAge: 21, minExperience: 1 },
  });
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
  assert.deepEqual(await renterSide!.take(), ['balance', 'rentals']);
  assert.deepEqual(await guest!.take(), []);
});

test('a dead token is refused, and a password change disconnects', async () => {
  assert.equal(await (await connect('wrong')).closed, 4401);
  const { phone, token } = await h.newUser();
  const { closed } = await connect(token);
  await h.skipCodeWait(phone);
  await call('POST', '/auth/password/code', undefined, { phone });
  const { body } = await call('POST', '/auth/password/verify', undefined, { phone, code: '123456' });
  await call('POST', '/auth/password/reset', undefined, {
    resetToken: body.resetToken,
    password: 'secret234',
  });
  assert.equal(await closed, 4401);
});

test('signing out closes the socket of that phone only', async () => {
  const { phone, token } = await h.newUser();
  const second = await call('POST', '/auth/login', undefined, { phone, password: 'secret123' });
  const [first, other] = [await connect(token), await connect(second.body.token)];
  await call('POST', '/auth/logout', token);
  assert.equal(await first.closed, 4401);
  assert.equal(other.socket.readyState, WebSocket.OPEN);
});

test('one person cannot open sockets without end', async () => {
  const { token } = await h.newUser();
  const all = [];
  for (let i = 0; i < 21; i++) all.push(await connect(token));
  assert.equal(await all.at(-1)!.closed, 1013);
  assert.equal(all[0]!.socket.readyState, WebSocket.OPEN);
});
