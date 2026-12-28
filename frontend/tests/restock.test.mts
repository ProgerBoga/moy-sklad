import test from "node:test";
import assert from "node:assert/strict";
import { restockPlan } from "../src/lib/restock.ts";

const stock = [
  { onHand: 5, reserved: 1, min: 4 },
  { onHand: 15, reserved: 12, min: 10 },
];
const supply = { product: 1, count: 4, status: "В пути" };

test("На минимуме и выше пополнение не нужно", () => {
  assert.deepEqual(restockPlan([], [], []), []);
  assert.deepEqual(restockPlan([stock[0], { ...stock[0], min: 0 }], [], []), []);
});

test("Учитываем резерв, сохраняем индекс товара и складываем только его закупки", () => {
  const orders = [supply, { ...supply, product: 0 }, { ...supply, count: 2 }];
  assert.deepEqual(restockPlan(stock, orders, []), [
    { product: 1, available: 3, inTransit: 6, needed: 1, quantity: 1 },
  ]);
});

test("Приёмка учитывается в остатке, а не второй раз в поставке", () => {
  const after = [stock[0], { ...stock[1], onHand: 19 }];
  const before = restockPlan(stock, [supply], [])[0];
  const withIndex = restockPlan(after, [supply], [0])[0];
  const withStatus = restockPlan(after, [{ ...supply, status: "Принято" }], [])[0];
  assert.equal(before.needed, 3);
  assert.equal(withIndex.inTransit, 0);
  assert.equal(withIndex.needed, before.needed);
  assert.deepEqual(withStatus, withIndex);
});

test("После частичной приёмки в пути остаётся только непринятая часть закупки", () => {
  const after = [stock[0], { ...stock[1], onHand: 18 }];
  const [line] = restockPlan(after, [{ ...supply, status: "Частично", accepted: 3 }], []);
  assert.equal(line.inTransit, 1);
  assert.equal(line.needed, 3);
});

test("Поставки полностью покрывают нехватку — повторная закупка не нужна", () => {
  for (const count of [7, 8]) {
    const line = restockPlan(stock, [{ ...supply, count }], [])[0];
    assert.equal(line.needed, 0);
    assert.equal(line.quantity, 0);
  }
});

test("В одной закупке не больше 99 999 штук, при этом виден весь дефицит", () => {
  const line = restockPlan([{ onHand: 0, reserved: 0, min: 125000 }], [], [])[0];
  assert.equal(line.needed, 125000);
  assert.equal(line.quantity, 99999);
});
