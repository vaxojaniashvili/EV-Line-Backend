import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as h from './helpers.ts';
import { answer, book, call, db, form, schema } from './helpers.ts';

const admin = await h.newAdmin();
const read = async () => (await call('GET', '/admin/settings', admin.token)).body;
const save = async (changes: object, token = admin.token) => {
  const { promoImageUrl: _image, ...values } = await read();
  return call('PUT', '/admin/settings', token, { ...values, ...changes });
};
const same = (text: string) => ({ ka: text, en: text, ru: text });
const companyCar = async (changes = {}) => {
  const { agreedPercent: _percent, ...rest } = h.listing();
  const details = { ...rest, place: null, pickupIds: ['vake'], categories: [], features: [], ...changes };
  const data = { ...details, description: same('') };
  return call('POST', '/admin/cars', admin.token, form(['front'], data));
};

test('only an admin changes the settings, and everyone sees them at once', async () => {
  const user = await h.newUser();
  assert.equal((await call('GET', '/admin/settings', user.token)).status, 403);
  assert.equal((await save({}, user.token)).status, 403);
  assert.equal((await save({ commissionPercent: 200 })).code, 'invalid-input');
  assert.equal((await save({ terms: { ka: 'only one', en: '', ru: '' } })).code, 'invalid-input');
  const support = {
    phone: '+995322000000',
    email: 'a@b.ge',
    hours: same(''),
    callNote: same(''),
    emailNote: same(''),
  };
  assert.equal((await save({ support })).status, 204);
  const { body } = await call('GET', '/settings');
  assert.equal(body.support.phone, '+995322000000');
  assert.ok(!('rejectReasons' in body));
  assert.equal(body.faq.length, 4);
});

test('a new price is used at once, and an old price on the screen is refused', async () => {
  const before = await read();
  const [owner, renter] = [await h.newUser(), await h.verifiedUser()];
  const carId = await h.publishedCar(owner.token, admin.token);
  const extras = before.extras.map((extra: { id: string }) =>
    extra.id === 'insurance' ? { ...extra, pricePerDay: 40 } : extra,
  );
  await save({ extras, commissionPercent: 20 });
  assert.equal((await book(renter.token, carId, { total: 375 })).code, 'settings-changed');
  const { body } = await book(renter.token, carId);
  assert.equal(body.total, 420);
  await save({ extras: before.extras, commissionPercent: 15 });
  const confirmed = await answer(owner.token, body.id, 'confirmed');
  assert.equal(confirmed.body.earning, 336, 'the booking keeps the percent of its own day');
  assert.equal(confirmed.body.extras[0].en, 'Full insurance');
  assert.equal((await call('POST', `/rentals/${body.id}/extend`, renter.token)).body.total, 560);
  await save({ extras: extras.map((extra: object) => ({ ...extra, active: false })) });
  assert.deepEqual((await call('GET', '/settings')).body.extras, []);
  await save({ extras: before.extras });
});

test('an extra day brings the discount', async () => {
  const [owner, renter] = [await h.newUser(), await h.verifiedUser()];
  const { body } = await book(renter.token, await h.publishedCar(owner.token, admin.token), {
    days: 6,
    extras: [],
  });
  await answer(owner.token, body.id, 'confirmed');
  assert.deepEqual([body.total, body.nextDayPrice], [600, 30]);
  assert.equal((await call('POST', `/rentals/${body.id}/extend`, renter.token)).body.total, 630);
});

test('delivery needs an address, and the owner sees it', async () => {
  const [owner, renter] = [await h.newUser(), await h.verifiedUser()];
  const carId = await h.publishedCar(owner.token, admin.token);
  const extras = ['delivery', 'childSeat'];
  assert.equal((await book(renter.token, carId, { extras })).code, 'address-missing');
  assert.equal((await book(renter.token, carId, { extras, deliveryAddress: 'Vake 5' })).status, 201);
  const [request] = (await call('GET', '/hosting/requests', owner.token)).body;
  assert.equal(request.deliveryAddress, 'Vake 5');
  assert.deepEqual(request.extras.map(({ en }: { en: string }) => en).sort(), [
    'Child seat',
    'Delivery to address',
  ]);
});

test('a car is picked up only where it stands', async () => {
  const renter = await h.verifiedUser();
  assert.equal((await companyCar({ pickupIds: [] })).code, 'pickup-missing');
  const { id } = (await companyCar()).body;
  assert.equal((await book(renter.token, id, { pickupId: 'batumi' })).code, 'settings-changed');
  assert.equal((await book(renter.token, id)).code, 'pickup-missing');
  const { pickupPoints } = await read();
  const without = pickupPoints.filter((point: { id: string }) => point.id !== 'vake');
  assert.equal((await save({ pickupPoints: without })).code, 'pickup-in-use');
  const { body } = await book(renter.token, id, { pickupId: 'vake' });
  assert.equal(body.pickup.name.en, 'Vake');
  const place = { latitude: 41.7, longitude: 44.8, address: 'Own yard' };
  const own = (await companyCar({ place, pickupIds: [] })).body;
  assert.equal((await call('GET', `/cars/${own.id}`, renter.token)).body.place.address, 'Own yard');
  const everywhere = (await companyCar({ pickupIds: pickupPoints.map((point: { id: string }) => point.id) }))
    .body;
  const [row] = await db.select().from(schema.cars).where(h.eq(schema.cars.id, everywhere.id));
  assert.equal(row!.pickupIds, null, 'every point, also the ones added later');
  await h.pay(admin.token, body.id);
  await call('POST', `/admin/rentals/${body.id}/cancel`, admin.token);
});

test('an owner agrees to the percent of today', async () => {
  const owner = await h.newUser();
  const add = (changes: object) =>
    call('POST', '/hosting/listings', owner.token, form(h.LISTING_FILES, h.listing(changes)));
  assert.equal((await add({ agreedPercent: 10 })).code, 'settings-changed');
  assert.equal((await add({ pricePerDay: 10 })).code, 'settings-changed');
  const { body } = await add({});
  const [car] = await db.select().from(schema.cars).where(h.eq(schema.cars.id, body.id));
  assert.equal(car!.agreedPercent, 15);
  const reason = 'ნომერი არ ემთხვევა';
  await call('POST', `/admin/listings/${body.id}`, admin.token, { status: 'rejected', reason });
  const [mine] = (await call('GET', '/hosting/listings', owner.token)).body;
  assert.equal(mine.rejectReason.en, 'The plate does not match');
});

test('terms must be accepted once they exist', async () => {
  await save({ terms: same('Terms'), privacy: same('Privacy') });
  const phone = '577000001';
  await call('POST', '/auth/register/code', undefined, { phone });
  const register = (more: object) =>
    call('POST', '/auth/register', undefined, {
      name: 'Ana',
      phone,
      password: 'secret123',
      code: '123456',
      ...more,
    });
  assert.equal((await register({})).code, 'terms-required');
  const { body } = await register({ acceptedTerms: true });
  const [user] = await db.select().from(schema.users).where(h.eq(schema.users.id, body.user.id));
  assert.ok(user!.termsAcceptedAt);
  await save({ terms: same(''), privacy: same('') });
});

test('the promo picture and the station note come from the admin', async () => {
  assert.equal((await call('PUT', '/admin/settings/promo-image', admin.token, form(['image']))).status, 204);
  const url = (await call('GET', '/settings')).body.promoImageUrl;
  assert.equal((await call('GET', url.replace('/v1', ''))).status, 200);
  await save({ minWithdrawal: 5 });
  assert.equal((await call('GET', '/settings')).body.promoImageUrl, url, 'saving keeps the picture');
  await call('DELETE', '/admin/settings/promo-image', admin.token);
  assert.equal((await call('GET', '/settings')).body.promoImageUrl, null);
  await save({ minWithdrawal: 1 });
});

test('a person deletes the account, and the personal data goes with it', async () => {
  const [owner, renter] = [await h.newUser('Leaving Person'), await h.verifiedUser()];
  const carId = await h.publishedCar(owner.token, admin.token);
  const { id } = (await book(renter.token, carId)).body;
  const leave = (token: string, password = 'secret123') => call('DELETE', '/me', token, { password });
  assert.equal((await leave(owner.token, 'wrong')).code, 'wrong-password');
  assert.equal((await leave(owner.token)).code, 'account-has-bookings');
  await call('POST', `/admin/rentals/${id}/cancel`, admin.token);
  assert.equal((await leave(owner.token)).status, 204);
  assert.equal((await call('GET', '/me', owner.token)).status, 401);
  assert.equal((await call('GET', `/cars/${carId}`)).status, 404);
  const [row] = await db.select().from(schema.users).where(h.eq(schema.users.id, owner.id));
  assert.ok(!JSON.stringify(row).includes('Leaving') && !JSON.stringify(row).includes(owner.phone));
  assert.equal((await call('GET', `/admin/users/${owner.id}`, admin.token)).status, 404);
  assert.equal((await leave(admin.token)).status, 403);
  await call('POST', '/auth/register/code', undefined, { phone: owner.phone });
  const again = { name: 'New', phone: owner.phone, password: 'secret123', code: '123456' };
  assert.equal(
    (await call('POST', '/auth/register', undefined, again)).status,
    201,
    'the number is free again',
  );
});

test('a checked name changes only through an admin, and changes are listed', async () => {
  const [fresh, checked] = [await h.newUser(), await h.verifiedUser()];
  assert.equal((await call('PATCH', '/me', fresh.token, { name: 'New Name' })).body.name, 'New Name');
  assert.equal((await call('PATCH', '/me', checked.token, { name: 'New Name' })).code, 'name-locked');
  await call('PATCH', `/admin/users/${checked.id}`, admin.token, { name: 'Right Name' });
  assert.equal((await call('GET', '/me', checked.token)).body.name, 'Right Name');
  const { body } = await call('GET', '/admin/actions', admin.token);
  assert.equal(body.items[0].action, `PATCH /admin/users/${checked.id}`);
  assert.equal((await call('GET', '/admin/actions', fresh.token)).status, 403);
  await call('POST', `/admin/users/${fresh.id}/block`, admin.token, { blocked: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await call('GET', '/admin/actions', admin.token)).body.items[0].choice, 'blocked:true');
});
