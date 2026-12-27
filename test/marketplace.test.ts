import assert from 'node:assert/strict';
import { test } from 'node:test';

import { eq } from 'drizzle-orm';

import * as h from './helpers.ts';
import { answer, book, call, db, form, inspect, listing, LISTING_FILES, schema } from './helpers.ts';

const DAY = 86_400_000;
const IBAN = 'GE29NB0000000101904917';
const admin = await h.newAdmin();
const setup = async (changes = {}) => {
  const [owner, renter] = [await h.newUser('Owner'), await h.verifiedUser('Renter')];
  return { owner, renter, carId: await h.publishedCar(owner.token, admin.token, changes) };
};
const setTimes = (id: string, startsAt: number, endsAt: number) =>
  db
    .update(schema.rentals)
    .set({ startsAt: new Date(startsAt), endsAt: new Date(endsAt) })
    .where(eq(schema.rentals.id, id));

test('from adding a car to taking the money out', async () => {
  const owner = await h.newUser('Owner');
  const renter = await h.verifiedUser('Renter');
  const missing = await call('POST', '/hosting/listings', owner.token, form(['front'], listing()));
  assert.equal(missing.code, 'photos-missing');
  const added = await call('POST', '/hosting/listings', owner.token, form(LISTING_FILES, listing()));
  assert.equal(added.status, 201);
  assert.match(added.body.plate, /^AB-\d{3}-CD$/);
  const { id } = added.body;
  assert.equal((await call('GET', `/cars/${id}`)).status, 404, 'hidden until approved');
  assert.equal((await book(renter.token, id)).status, 404);

  await call('POST', `/admin/listings/${id}`, admin.token, { status: 'approved' });
  const car = await call('GET', `/cars/${id}`, owner.token);
  assert.equal(car.body.isMine, true);
  assert.ok(!('documents' in car.body) && !('ownerId' in car.body));
  assert.equal((await call('GET', `/cars/${id}`)).body.isMine, false);

  // 7 days at 100 with 10% off, plus 25 a day for insurance.
  const rental = await book(renter.token, id, { days: 7, total: 1 });
  assert.equal(rental.body.total, 805);
  assert.equal(rental.body.pickupId, 'owner');
  assert.equal((await inspect(renter.token, rental.body.id, 'pickup')).code, 'not-confirmed');
  assert.equal(
    (await answer(renter.token, rental.body.id, 'confirmed')).status,
    404,
    'only the owner answers',
  );
  assert.equal((await answer(admin.token, rental.body.id, 'confirmed')).status, 404, 'not even the admin');
  const confirmed = await answer(owner.token, rental.body.id, 'confirmed');
  assert.equal(confirmed.body.earning, 684);
  assert.equal((await answer(owner.token, rental.body.id, 'declined')).code, 'already-answered');
  const lock = (locked: boolean) => call('PUT', `/rentals/${rental.body.id}/lock`, renter.token, { locked });
  assert.equal((await lock(false)).code, 'not-picked-up');

  assert.equal((await inspect(renter.token, rental.body.id, 'pickup', ['front'])).code, 'photos-missing');
  const picked = await inspect(renter.token, rental.body.id, 'pickup');
  assert.equal(picked.body.status, 'active');
  assert.equal(picked.body.locked, false);
  assert.equal((await lock(true)).body.locked, true);
  assert.equal((await call('POST', `/rentals/${rental.body.id}/cancel`, renter.token)).code, 'cannot-cancel');

  const [request] = (await call('GET', '/hosting/requests', owner.token)).body;
  const photo = request.inspections.pickup.front.replace('/v1', '');
  assert.equal((await call('GET', photo, owner.token)).status, 200, 'the owner sees the pickup photos');
  assert.equal((await call('GET', photo, (await h.newUser()).token)).status, 404);

  const balance = async () => (await call('GET', '/hosting/balance', owner.token)).body;
  const withdraw = (amount: number, iban = IBAN) =>
    call('POST', '/hosting/withdrawals', owner.token, { amount, iban });
  assert.equal((await balance()).held, 684);
  assert.equal((await withdraw(1)).code, 'not-enough-money');
  assert.equal((await inspect(renter.token, rental.body.id, 'return')).body.status, 'completed');
  assert.equal((await balance()).available, 684);

  assert.equal((await withdraw(10, 'GE00NB0000000101904917')).code, 'invalid-iban');
  assert.equal((await withdraw(-5)).code, 'invalid-input');
  const both = await Promise.all([withdraw(600), withdraw(600)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], 'the same money is not paid twice');
  assert.equal((await balance()).available, 84);
  const [first] = (await balance()).withdrawals;
  assert.ok(!JSON.stringify(first).includes(IBAN) && first.ibanLast4 === '4917');
  await call('POST', `/admin/withdrawals/${first.id}`, admin.token, { status: 'rejected' });
  assert.equal((await balance()).available, 684, 'a rejected withdrawal returns');
});

test('who may book', async () => {
  const { owner, renter, carId } = await setup();
  assert.equal((await book(undefined as never, carId)).status, 401);
  assert.equal((await book((await h.newUser()).token, carId)).code, 'not-verified');
  await db
    .insert(schema.verifications)
    .values({ userId: owner.id, status: 'approved', identity: 'idCard', photos: {} });
  assert.equal((await book(owner.token, carId)).code, 'own-car');
  assert.equal((await book(renter.token, carId, { days: 31 })).code, 'invalid-input');
  const twice = await Promise.all([book(renter.token, carId), book(renter.token, carId)]);
  assert.deepEqual(twice.map((r) => r.status).sort(), [201, 409], 'a double tap books once');
});

test('one car cannot go to two people on the same days', async () => {
  const { owner, renter, carId } = await setup();
  const other = await h.verifiedUser();
  const [a, b] = [await book(renter.token, carId), await book(other.token, carId)];
  const answers = await Promise.all([a, b].map((r) => answer(owner.token, r.body.id, 'confirmed')));
  assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409]);
  const third = await h.verifiedUser();
  assert.equal((await book(third.token, carId, { startOffset: 1 })).code, 'car-busy');
  assert.equal((await book(third.token, carId, { startOffset: 5 })).status, 201);
});

test('one more day costs the daily rate, unless the next person needs the car', async () => {
  const { owner, renter, carId } = await setup();
  const mine = (await book(renter.token, carId)).body;
  await answer(owner.token, mine.id, 'confirmed');
  const extend = () => call('POST', `/rentals/${mine.id}/extend`, renter.token);
  const longer = (await extend()).body;
  assert.deepEqual([longer.days, longer.total], [4, mine.total + 125]);
  const next = await h.verifiedUser();
  const theirs = await book(next.token, carId, { startOffset: 5 });
  await answer(owner.token, theirs.body.id, 'confirmed');
  assert.equal((await extend()).status, 200);
  assert.equal((await extend()).code, 'car-busy');
});

test('waiting for the owner does not use up paid time', async () => {
  const { owner, renter, carId } = await setup();
  const { id } = (await book(renter.token, carId)).body;
  await setTimes(id, Date.now() - 2 * DAY, Date.now() + DAY);
  const { startsAt, endsAt } = (await answer(owner.token, id, 'confirmed')).body;
  assert.ok(Date.now() - startsAt < 5000);
  assert.equal(endsAt - startsAt, 3 * DAY);
});

test('pickup only during the rental, and a late car stays taken', async () => {
  const { owner, renter, carId } = await setup();
  const early = (await book(renter.token, carId, { startOffset: 2 })).body;
  await answer(owner.token, early.id, 'confirmed');
  assert.equal((await inspect(renter.token, early.id, 'pickup')).code, 'too-early');
  await setTimes(early.id, Date.now() - DAY, Date.now() + DAY);
  assert.equal((await inspect(renter.token, early.id, 'pickup')).status, 200);
  await setTimes(early.id, Date.now() - 3 * DAY, Date.now() - DAY);
  const next = await h.verifiedUser();
  assert.equal((await book(next.token, carId)).code, 'car-busy');
  await inspect(renter.token, early.id, 'return');
  assert.equal((await book(next.token, carId)).status, 201);
});

test('a booking is cancelled only when the owner or an admin agrees, and strangers cannot touch a booking', async () => {
  const { owner, renter, carId } = await setup();
  const { id } = (await book(renter.token, carId)).body;
  await answer(owner.token, id, 'confirmed');
  const other = await h.verifiedUser();
  for (const action of ['cancel', 'extend']) {
    assert.equal((await call('POST', `/rentals/${id}/${action}`, other.token)).status, 404);
  }
  assert.equal((await inspect(other.token, id, 'pickup')).status, 404);
  const admin = await h.newAdmin();
  const ask = () => call('POST', `/rentals/${id}/cancel`, renter.token);
  const decide = (token: string, status: string, side = 'hosting/requests') =>
    call('POST', `/${side}/${id}/cancellation`, token, { status });
  assert.equal((await decide(owner.token, 'approved')).code, 'already-answered', 'nobody asked yet');

  const asked = await ask();
  assert.equal(asked.body.status, 'confirmed');
  assert.equal(asked.body.cancelRequest, 'pending');
  assert.equal((await book(other.token, carId)).code, 'car-busy', 'asking does not free the car');
  assert.equal((await call('POST', `/rentals/${id}/extend`, renter.token)).code, 'cancel-requested');
  assert.equal((await decide(renter.token, 'approved')).status, 404, 'the renter cannot agree');
  assert.equal((await decide(renter.token, 'approved', 'admin/rentals')).status, 403);
  const waiting = await call('GET', '/admin/rentals?status=cancelRequested', admin.token);
  assert.ok(waiting.body.items.some((item: { id: string }) => item.id === id));
  assert.ok((await call('GET', '/admin/stats', admin.token)).body.waiting.cancellations >= 1);

  assert.equal((await decide(owner.token, 'rejected')).status, 204);
  const [kept] = (await call('GET', '/rentals', renter.token)).body;
  assert.deepEqual([kept.status, kept.cancelRequest], ['confirmed', 'rejected']);
  await ask();
  assert.equal((await decide(admin.token, 'approved', 'admin/rentals')).status, 204);
  assert.equal((await decide(owner.token, 'rejected')).code, 'already-answered');
  assert.equal((await call('GET', '/rentals', renter.token)).body[0].status, 'cancelled');
  assert.equal((await book(other.token, carId)).status, 201);
  assert.equal((await call('GET', '/rentals', renter.token)).body[0].car.id, carId);
});

test('an unanswered booking also needs a yes to be cancelled, and pickup takes the wish back', async () => {
  const { owner, renter, carId } = await setup();
  const { id } = (await book(renter.token, carId)).body;
  const ask = () => call('POST', `/rentals/${id}/cancel`, renter.token);
  const decide = (status: string) =>
    call('POST', `/hosting/requests/${id}/cancellation`, owner.token, { status });
  assert.equal((await ask()).body.status, 'pending');
  assert.equal((await answer(owner.token, id, 'confirmed')).code, 'cancel-requested');
  await decide('rejected');
  assert.equal((await answer(owner.token, id, 'confirmed')).status, 200);
  await ask();
  const picked = await inspect(renter.token, id, 'pickup');
  assert.deepEqual([picked.body.status, picked.body.cancelRequest], ['active', null]);
  assert.equal((await decide('approved')).code, 'already-answered');
});

test('a rejected car can be corrected, a published one only paused', async () => {
  const { owner, carId } = await setup();
  const stranger = await h.newUser();
  const details = listing();
  const added = await call('POST', '/hosting/listings', owner.token, form(LISTING_FILES, details));
  const url = `/hosting/listings/${added.body.id}`;
  const clash = await call('POST', '/hosting/listings', stranger.token, form(LISTING_FILES, details));
  assert.equal(clash.code, 'plate-taken');
  assert.equal((await call('PUT', url, owner.token, form([], details))).code, 'not-rejected');
  await call('POST', `/admin/listings/${added.body.id}`, admin.token, { status: 'rejected', reason: 'Dark' });
  assert.equal((await call('PUT', url, stranger.token, form([], details))).status, 404);
  const fixed = await call('PUT', url, owner.token, form(['front'], { ...details, pricePerDay: 90 }));
  assert.deepEqual([fixed.body.status, fixed.body.pricePerDay], ['pending', 90]);
  assert.notEqual(fixed.body.photos.front, added.body.photos.front);
  assert.equal(fixed.body.photos.back, added.body.photos.back);
  assert.equal((await call('DELETE', url, owner.token)).status, 204);

  const mine = `/hosting/listings/${carId}`;
  assert.equal((await call('DELETE', mine, owner.token)).code, 'already-published');
  await call('PATCH', mine, owner.token, { paused: true });
  assert.ok(!(await call('GET', '/cars')).body.some((car: { id: string }) => car.id === carId));
});

test('favourites', async () => {
  const { renter, carId } = await setup();
  await call('PUT', `/me/favorites/${carId}`, renter.token);
  await call('PUT', `/me/favorites/${carId}`, renter.token);
  assert.deepEqual((await call('GET', '/me/favorites', renter.token)).body, [carId]);
  await call('DELETE', `/me/favorites/${carId}`, renter.token);
  assert.deepEqual((await call('GET', '/me/favorites', renter.token)).body, []);
});
