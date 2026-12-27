import assert from 'node:assert/strict';
import { test } from 'node:test';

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
