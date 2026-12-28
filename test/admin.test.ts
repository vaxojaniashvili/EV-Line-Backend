import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as h from './helpers.ts';
import { answer, book, call, inspect, newAdmin, newUser, publishedCar, verifiedUser } from './helpers.ts';

test('the admin sees bookings, people and numbers, others do not', async () => {
  const admin = await newAdmin();
  const owner = await newUser('Owner Person');
  const renter = await verifiedUser('Renter_Person');
  const theirs = await publishedCar(owner.token, admin.token);
  const company = await publishedCar(admin.token, admin.token);
  for (const path of ['stats', 'rentals', 'users']) {
    assert.equal((await call('GET', `/admin/${path}`, renter.token)).status, 403);
  }

  const first = (await book(renter.token, theirs)).body;
  assert.equal((await call('GET', '/admin/rentals', admin.token)).body.items[0].canAnswer, false);
  await answer(owner.token, first.id, 'confirmed');
  await inspect(renter.token, first.id, 'pickup');
  await inspect(renter.token, first.id, 'return');
  await book(renter.token, company);

  const { body: stats } = await call('GET', '/admin/stats', admin.token);
  assert.equal(stats.waiting.rentals, 1);
  assert.deepEqual([stats.completedRentals, stats.commission, stats.companyIncome], [1, 56, 0]);

  const { body: all } = await call('GET', '/admin/rentals', admin.token);
  assert.equal(all.total, 2);
  assert.equal(all.items[0].canAnswer, true);
  assert.equal(all.items[0].commission, 0);
  assert.equal(all.items[1].owner.name, 'Owner Person');
  assert.equal(all.items[1].commission, 56);
  assert.equal(Object.keys(all.items[1].returnPhotos).length, 5);
  assert.equal((await call('GET', '/admin/rentals?status=completed', admin.token)).body.total, 1);
  assert.equal((await call('GET', '/admin/rentals?status=nope', admin.token)).status, 400);

  const find = async (q: string) =>
    (await call('GET', `/admin/users?q=${encodeURIComponent(q)}`, admin.token)).body;
  const { items } = await find('renter_');
  assert.deepEqual([items.length, items[0].rentals, items[0].verification], [1, 2, 'approved']);
  assert.equal((await find('owner')).items[0].cars, 1);
  assert.equal((await find('%')).total, 0, 'signs are not a pattern');
  assert.ok(!JSON.stringify(await find('')).includes('assword'));
});

const carDetails = (changes = {}) => {
  const { place: _place, agreedPercent: _percent, ...rest } = h.listing();
  const description = { ka: 'კარგი', en: 'Good', ru: 'Хорошая' };
  return {
    ...rest,
    place: null,
    pickupIds: ['vake'],
    categories: [] as string[],
    features: ['awd'],
    description,
    ...changes,
  };
};

test('an admin adds, edits, hides and deletes cars', async () => {
  const [admin, renter] = [await newAdmin(), await verifiedUser()];
  const missing = await call('POST', '/admin/cars', admin.token, h.form(['back'], carDetails()));
  assert.equal(missing.code, 'photos-missing');
  const details = carDetails({ categories: ['premium'], horsepower: 300 });
  const { body } = await call('POST', '/admin/cars', admin.token, h.form(['front'], details));
  const url = `/admin/cars/${body.id}`;
  const shown = async () => (await call('GET', `/cars/${body.id}`)).status === 200;
  assert.ok(await shown());
  const clash = await call('POST', '/admin/cars', admin.token, h.form(['front'], details));
  assert.equal(clash.code, 'plate-taken');

  const before = (await call('GET', url, admin.token)).body;
  assert.deepEqual([before.isCompany, before.categories], [true, ['electric', 'sedan', 'premium']]);
  await call(
    'PUT',
    url,
    admin.token,
    h.form(['front', 'side'], { ...details, pricePerDay: 222, body: 'suv' }),
  );
  const { body: edited } = await call('GET', url, admin.token);
  assert.deepEqual([edited.pricePerDay, edited.categories[1]], [222, 'suv']);
  assert.deepEqual(Object.keys(edited.photos).sort(), ['front', 'side']);
  assert.equal((await call('GET', before.photos.front.replace('/v1', ''))).status, 404, 'old photo is gone');

  assert.equal((await call('PATCH', url, admin.token, {})).status, 400);
  await call('PATCH', url, admin.token, { paused: true });
  assert.equal(await shown(), false);
  await call('PATCH', url, admin.token, { paused: false });
  assert.equal((await call('DELETE', url, renter.token)).status, 403);

  const rental = (await book(renter.token, body.id, { pickupId: 'vake' })).body;
  assert.equal((await call('DELETE', url, admin.token)).code, 'car-has-bookings');
  assert.equal((await call('POST', `/admin/rentals/${rental.id}/cancel`, admin.token)).status, 204);
  assert.equal((await call('DELETE', url, admin.token)).status, 204);
  assert.equal(await shown(), false);
  assert.equal((await call('GET', url, admin.token)).status, 404);
  const [old] = (await call('GET', '/rentals', renter.token)).body;
  assert.deepEqual([old.status, old.car.id], ['cancelled', body.id]);
  assert.equal((await call('GET', `/admin/rentals/${rental.id}`, admin.token)).body.car.plate, before.plate);

  const again = await call('POST', '/admin/cars', admin.token, h.form(['front'], details));
  assert.equal(again.status, 201, 'the plate is free again');
  assert.equal((await call('DELETE', `/admin/cars/${again.body.id}`, admin.token)).status, 204);
  assert.equal(await h.db.$count(h.schema.cars, h.eq(h.schema.cars.id, again.body.id)), 0);
});

test('lists can be searched and filtered', async () => {
  const [admin, owner] = [await newAdmin(), await newUser('Giorgi Filter')];
  const theirs = await publishedCar(owner.token, admin.token, { brand: 'Kia', model: 'EV6' });
  await call('POST', '/admin/cars', admin.token, h.form(['front'], carDetails({ fuel: 'hybrid' })));
  const ids = async (query: string) => {
    const { body } = await call('GET', `/admin/cars?${query}`, admin.token);
    assert.equal(body.total, body.items.length);
    return body.items.map(({ id }: { id: string }) => id);
  };
  assert.deepEqual(await ids('q=kia%20ev6'), [theirs]);
  assert.deepEqual(await ids('q=giorgi'), [theirs]);
  assert.deepEqual(await ids(`ownerId=${owner.id}`), [theirs]);
  assert.ok(!(await ids('owner=company')).includes(theirs));
  assert.ok(!(await ids('fuel=hybrid')).includes(theirs));
  await call('POST', `/admin/listings/${theirs}`, admin.token, { status: 'rejected', reason: 'Old photo' });
  assert.deepEqual(await ids('status=rejected&q=ev6'), [theirs]);
  assert.equal((await call('GET', `/cars/${theirs}`)).status, 404, 'taken out of the app');
});

test('a blocked person is signed out and cannot come back until unblocked', async () => {
  const [admin, owner] = [await newAdmin(), await newUser('Blocked Person')];
  const carId = await publishedCar(owner.token, admin.token);
  const block = (id: string, blocked: boolean) =>
    call('POST', `/admin/users/${id}/block`, admin.token, { blocked });
  const login = () => call('POST', '/auth/login', undefined, { phone: owner.phone, password: 'secret123' });
  assert.equal((await block(admin.id, true)).code, 'cannot-block-admin');
  assert.equal((await call('GET', '/me', admin.token)).status, 200, 'the admin is still signed in');
  assert.equal((await block(owner.id, true)).status, 204);
  assert.equal((await call('GET', '/me', owner.token)).status, 401);
  assert.equal((await login()).code, 'blocked');
  assert.equal((await call('GET', `/cars/${carId}`)).status, 404);
  const { body } = await call('GET', '/admin/users?status=blocked', admin.token);
  assert.deepEqual([body.total, body.items[0].id, body.items[0].cars], [1, owner.id, 1]);

  await h.skipCodeWait(owner.phone);
  await call('POST', '/auth/password/code', undefined, { phone: owner.phone });
  const check = await call('POST', '/auth/password/verify', undefined, {
    phone: owner.phone,
    code: '123456',
  });
  const reset = { resetToken: check.body.resetToken, password: 'secret234' };
  assert.equal((await call('POST', '/auth/password/reset', undefined, reset)).code, 'blocked');
  await block(owner.id, false);
  assert.equal((await login()).status, 200);
  const page = (await call('GET', `/admin/users/${owner.id}`, admin.token)).body;
  assert.deepEqual([page.balance.available, page.documents, page.verification], [0, null, 'none']);
});

test('an admin ends a rental whose return photos never came', async () => {
  const [admin, owner, renter] = [await newAdmin(), await newUser(), await verifiedUser()];
  const { id } = (await book(renter.token, await publishedCar(owner.token, admin.token))).body;
  const end = () => call('POST', `/admin/rentals/${id}/complete`, admin.token);
  await answer(owner.token, id, 'confirmed');
  assert.equal((await end()).code, 'not-picked-up');
  await inspect(renter.token, id, 'pickup');
  assert.equal((await call('POST', `/admin/rentals/${id}/cancel`, admin.token)).code, 'cannot-cancel');
  assert.equal((await end()).status, 204);
  await h.pay(admin.token, id);
  assert.ok((await call('GET', '/hosting/balance', owner.token)).body.available > 0);
  assert.equal((await call('GET', `/admin/rentals?userId=${owner.id}`, admin.token)).body.total, 1);
});

test('an admin manages the chargers', async () => {
  const admin = await newAdmin();
  const text = { ka: 'სადგური', en: 'Station', ru: 'Станция' };
  const charger = (connectors: unknown[]) => ({
    ...{ name: text, address: text, latitude: 41.7, longitude: 44.8, powerKw: 60, pricePerKwh: 0.85 },
    connectors,
  });
  const send = (method: string, id: string, connectors: unknown[]) =>
    call(method, `/admin/chargers${id}`, admin.token, charger(connectors));
  const list = async () => (await call('GET', '/chargers')).body;
  assert.equal((await send('POST', '', [{ type: 'CCS2', status: 'busy' }])).status, 400, 'busy until when?');
  const { body } = await send('POST', '', [{ type: 'CCS2', status: 'busy', minutes: 20 }]);
  const [{ connectors }] = await list();
  assert.ok(Math.abs(connectors[0].state.endsAt - Date.now() - 20 * 60_000) < 5000);
  await send('PUT', `/${body.id}`, [
    { type: 'CCS2', status: 'busy', minutes: 40 },
    { type: 'Type 2', status: 'available' },
  ]);
  const [changed] = await list();
  assert.equal(changed.connectors[0].state.startedAt, connectors[0].state.startedAt);
  assert.equal(changed.connectors[1].id, '2');
  assert.equal((await call('DELETE', `/admin/chargers/${body.id}`, admin.token)).status, 204);
  assert.equal((await call('DELETE', `/admin/chargers/${body.id}`, admin.token)).status, 404);
  assert.equal((await list()).length, 0);
});

test('every change of an admin is written down, also a refused one', async () => {
  const [user, admin] = [await h.newUser(), await h.newAdmin()];
  const rows = () =>
    h.db.select().from(h.schema.adminActions).where(h.eq(h.schema.adminActions.adminId, admin.id));
  await h.call('GET', '/admin/users', admin.token);
  assert.equal((await rows()).length, 0, 'reading is not a change');
  await h.call('POST', `/admin/users/${user.id}/block`, admin.token, { blocked: true });
  await h.call('POST', `/admin/users/${admin.id}/block`, admin.token, { blocked: true });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const saved = (await rows()).map(({ action, details, status }) => ({ action, details, status }));
  assert.deepEqual(new Set(saved.map(({ status }) => status)), new Set([204, 409]));
  const [first] = saved.filter(({ status }) => status === 204);
  assert.equal(first!.action, `POST /admin/users/${user.id}/block`);
  assert.deepEqual(first!.details, { blocked: true });
});
