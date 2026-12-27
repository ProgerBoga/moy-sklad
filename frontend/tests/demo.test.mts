import test from "node:test";
import assert from "node:assert/strict";
import { orders, debt, total, draft, today, cash, stock, lowStock, match } from "../src/lib/demo.ts";

test("шаг 8 — долг рассчитан только по выданному товару", () => {
  const order = orders.find(item => item.id === 41)!;
  assert.equal(order.count - order.sent, 3);
  assert.equal(total(order), 700);
  assert.equal(debt(order), 150);
});
test("сумма выдач разделена на платежи и долг", () => {
  assert.equal(today, cash + orders.reduce((sum, o) => sum + debt(o), 0));
});
test("остаток ниже минимума с учётом резерва", () => {
  assert.equal(lowStock.length, 3);
  assert.ok(lowStock.every(p => p.onHand >= p.min && p.onHand - p.reserved < p.min));
});
test("поиск по артикулу и названию", () => {
  assert.ok(match(" bx-120 ", stock[0].sku));
  assert.ok(match("коробка", stock[0].title));
  assert.ok(!match("палета", stock[0].title));
});
test("черновик не создаёт долг и не принимает ошибочные значения", () => {
  const order = draft("  Клиент ", 1, 2, 49);
  assert.equal(order.customer, "Клиент");
  assert.equal(total(order), 1300);
  assert.equal(debt(order), 0);
  for (const n of [0, -1, 1.1, 100000, NaN]) assert.throws(() => draft("Клиент", 0, n, 49));
  assert.throws(() => draft("  ", 0, 1, 49));
  assert.throws(() => draft("Клиент", 15, 1, 49));
});
