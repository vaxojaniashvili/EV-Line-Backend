import assert from 'node:assert/strict';
import { test } from 'node:test';

import * as h from './helpers.ts';
import { answer, book, call, db, eq, form, inspect, schema } from './helpers.ts';

const DAY = 86_400_000;
const IBAN = 'GE29NB0000000101904917';
const admin = await h.newAdmin();
const day = (offset: number) =>
  new Date(Date.now() + 4 * 3_600_000 + offset * DAY).toISOString().slice(0, 10);
const row = (phone: string, changes = {}) => ({
  name: 'Driver',
  phone,
  orders: 10,
  net: 200.55,
  commission: 50,
  cash: 80.25,
  ...changes,
});
const file = (rows: object[], changes = {}) => ({
  provider: 'bolt',
  from: day(-7),
  to: day(-1),
  rows,
  ...changes,
});
const upload = (rows: object[], changes = {}) =>
  call('POST', '/admin/taxi', admin.token, file(rows, changes));
const receive = (id: string, received = true) =>
  call('POST', `/admin/taxi/${id}/received`, admin.token, { received });
const balanceOf = async (token: string) => (await call('GET', '/hosting/balance', token)).body;
const earn = async (phone: string, net: number, provider = 'bolt') => {
  const { body } = await upload([row(phone, { net, cash: 0 })], { provider });
  await receive(body.id);
  return body.id as string;
};
const rented = async (days = 4) => {
  const [owner, renter] = [await h.newUser('Owner'), await h.verifiedUser('Renter')];
  const carId = await h.publishedCar(owner.token, admin.token);
  const { body } = await book(renter.token, carId, { days, extras: [] });
  await answer(owner.token, body.id, 'confirmed');
  return { owner, renter, carId, id: body.id as string, total: body.total as number };
};
const plateOf = async (carId: string) =>
  (await db.select().from(schema.cars).where(eq(schema.cars.id, carId)))[0]!.plate;
const fine = (data: object, token = admin.token) =>
  call(
    'POST',
    '/admin/fines',
    token,
    form(['photo'], {
      plate: 'AA-111-AA',
      violation: 'Speeding',
      amount: 50,
      occurredAt: new Date(Date.now() - 1000).toISOString(),
      dueAt: null,
      phone: null,
      ...data,
    }),
  );

test('only an admin uploads earnings and fines', async () => {
  const user = await h.newUser();
  assert.equal((await call('POST', '/admin/taxi', user.token, file([row(user.phone)]))).status, 403);
  assert.equal((await call('POST', '/admin/taxi/preview', user.token, file([row(user.phone)]))).status, 403);
  assert.equal((await fine({ phone: user.phone }, user.token)).status, 403);
  assert.equal((await call('GET', '/driver/earnings')).status, 401);
});

test('earnings go to the balance once and only after the money arrives', async () => {
  const driver = await h.newUser('Driver');
  const rows = [row(`+995 ${driver.phone}`), row('599999999')];
  const preview = await call('POST', '/admin/taxi/preview', admin.token, file(rows));
  assert.deepEqual(
    preview.body.map((item: { status: string }) => item.status),
    ['ready', 'unknown'],
  );
  assert.equal((await upload([row('599999999')])).code, 'nothing-to-import');
  assert.equal((await upload(rows, { from: day(-1), to: day(-3) })).code, 'invalid-input');
  assert.equal((await upload(rows, { to: day(2) })).code, 'invalid-input');

  const both = await Promise.all([upload(rows), upload(rows)]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409], 'the same file counts once');
  const { id } = both.find(({ status }) => status === 201)!.body;
  assert.equal(
    (await upload(rows, { from: day(-2), to: day(-1) })).code,
    'nothing-to-import',
    'days overlap',
  );

  let money = await balanceOf(driver.token);
  assert.deepEqual([money.available, money.held], [0, 120.3]);
  await receive(id);
  money = await balanceOf(driver.token);
  assert.deepEqual([money.available, money.held], [120.3, 0]);
  const [earning] = (await call('GET', '/driver/earnings', driver.token)).body;
  assert.deepEqual([earning.orders, earning.net, earning.cash, earning.received], [10, 200.55, 80.25, true]);
  assert.deepEqual((await call('GET', '/driver/earnings', (await h.newUser()).token)).body, []);

  assert.equal((await call('DELETE', `/admin/taxi/${id}`, admin.token)).code, 'already-received');
  await call('POST', '/hosting/withdrawals', driver.token, { amount: 100, iban: IBAN });
  assert.equal((await receive(id, false)).code, 'already-spent');
  const list = (await call('GET', '/admin/taxi', admin.token)).body.items;
  assert.deepEqual([list[0].drivers, list[0].net, list[0].cash], [1, 200.55, 80.25]);
});

test('two rows of one driver are added up, a wrong file can be deleted', async () => {
  const driver = await h.newUser('Driver');
  const { body } = await upload([row(driver.phone), row(driver.phone)]);
  assert.equal((await balanceOf(driver.token)).held, 240.6);
  assert.equal((await call('DELETE', `/admin/taxi/${body.id}`, admin.token)).status, 204);
  assert.equal((await balanceOf(driver.token)).held, 0);
  assert.equal((await upload([row(driver.phone)])).status, 201);
});

test('cash above the earnings is a debt', async () => {
  const driver = await h.newUser('Driver');
  const { body } = await upload([row(driver.phone, { net: 50, cash: 80 })]);
  await receive(body.id);
  assert.equal((await balanceOf(driver.token)).available, -30);
  const leave = await call('DELETE', '/me', driver.token, { password: 'secret123' });
  assert.equal(leave.code, 'account-has-debt');
});

test('rent is paid from the balance', async () => {
  const { owner, renter, id, total } = await rented();
  const pay = (amount: number, token = renter.token) =>
    call('POST', `/driver/rent/${id}/pay`, token, { amount });
  assert.equal((await balanceOf(renter.token)).rent.left, total);
  assert.equal((await pay(100)).code, 'not-enough-money');
  await earn(renter.phone, 500);
  assert.equal((await pay(100, owner.token)).status, 404);
  assert.equal((await pay(total + 1)).code, 'cannot-pay');
  assert.equal((await pay(100)).status, 204);
  assert.equal((await h.pay(admin.token, id, false)).code, 'paid-from-balance');
  const rest = total - 100;
  const twice = await Promise.all([pay(rest), pay(rest)]);
  assert.deepEqual(twice.map(({ status }) => status).sort(), [204, 409]);
  const money = await balanceOf(renter.token);
  assert.deepEqual([money.available, money.rent, money.payments.length], [500 - total, null, 2]);
  await inspect(renter.token, id, 'pickup');
  await inspect(renter.token, id, 'return');
  assert.ok((await balanceOf(owner.token)).available > 0, 'the owner gets it');
});

test('a cancelled rental returns the money', async () => {
  const { renter, id } = await rented();
  await earn(renter.phone, 500);
  await call('POST', `/driver/rent/${id}/pay`, renter.token, { amount: 150 });
  assert.equal((await balanceOf(renter.token)).available, 350);
  await call('POST', `/admin/rentals/${id}/cancel`, admin.token);
  assert.equal((await balanceOf(renter.token)).available, 500);
  assert.equal((await call('GET', `/admin/rentals/${id}`, admin.token)).body.paidAmount, 0);
});

test('automatic rent takes only the days that have started', async () => {
  const { renter, id, total } = await rented(4);
  await earn(renter.phone, 120);
  const auto = (autoPay: boolean) => call('POST', `/admin/rentals/${id}/auto-pay`, admin.token, { autoPay });
  assert.equal((await auto(true)).status, 204);
  assert.equal((await balanceOf(renter.token)).available, 120, 'the car is not picked up yet');
  await inspect(renter.token, id, 'pickup');
  await auto(true);
  assert.equal((await balanceOf(renter.token)).available, 120 - total / 4);
  await auto(true);
  assert.equal((await balanceOf(renter.token)).available, 120 - total / 4, 'not twice for one day');
  await db
    .update(schema.rentals)
    .set({ startsAt: new Date(Date.now() - 2.5 * DAY) })
    .where(eq(schema.rentals.id, id));
  await auto(true);
  assert.equal((await balanceOf(renter.token)).available, 0, 'takes what there is');
  await earn(renter.phone, 1000, 'yandex');
  assert.equal((await balanceOf(renter.token)).available, 1000 - (total * 3) / 4 + 120, 'and the rest later');
});

test('a fine finds the driver by the plate and the time', async () => {
  const { renter, owner, carId, id } = await rented();
  const plate = await plateOf(carId);
  assert.equal((await fine({ plate })).code, 'driver-not-found', 'not picked up yet');
  await inspect(renter.token, id, 'pickup');
  const occurredAt = new Date().toISOString();
  assert.equal((await fine({ plate, occurredAt: day(-3) + 'T10:00:00+04:00' })).code, 'driver-not-found');
  assert.equal((await fine({ plate, occurredAt: day(3) + 'T10:00:00+04:00' })).code, 'invalid-input');
  assert.equal((await fine({ plate, occurredAt })).status, 201);
  assert.equal((await fine({ plate, occurredAt })).code, 'fine-exists');

  const [mine] = (await call('GET', '/driver/fines', renter.token)).body;
  assert.deepEqual([mine.amount, mine.paidAt], [50, null]);
  const photo = mine.photo.replace('/v1', '');
  assert.equal((await call('GET', photo, renter.token)).status, 200);
  assert.equal((await call('GET', photo, owner.token)).status, 404);
  assert.deepEqual((await call('GET', '/driver/fines', owner.token)).body, []);

  const pay = (token = renter.token) => call('POST', `/driver/fines/${mine.id}/pay`, token);
  assert.equal((await pay(owner.token)).status, 404);
  assert.equal((await pay()).code, 'not-enough-money');
  await earn(renter.phone, 200);
  const twice = await Promise.all([pay(), pay()]);
  assert.deepEqual(twice.map(({ status }) => status).sort(), [200, 409]);
  assert.equal((await balanceOf(renter.token)).available, 150);
  const mark = (value: string) => call('POST', `/admin/fines/${mine.id}`, admin.token, { mark: value });
  assert.equal((await mark('paid')).code, 'already-answered');
  assert.equal((await mark('settled')).status, 204);
  assert.equal((await mark('cancelled')).status, 204);
  assert.equal((await balanceOf(renter.token)).available, 200, 'a cancelled fine is returned');
  assert.equal((await mark('cancelled')).code, 'already-answered');
});

test('a fine for a phone number', async () => {
  const driver = await h.newUser('Driver');
  assert.equal((await fine({ phone: '599999998' })).code, 'user-not-found');
  assert.equal((await fine({ phone: driver.phone })).status, 201);
  const leave = await call('DELETE', '/me', driver.token, { password: 'secret123' });
  assert.equal(leave.code, 'account-has-debt');
  const { items } = (await call('GET', '/admin/fines?status=unpaid&q=' + driver.phone, admin.token)).body;
  assert.equal(items.length, 1);
});
