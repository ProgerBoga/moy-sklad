import assert from "node:assert/strict";
import test from "node:test";
import { debt, stock } from "../src/lib/demo.ts";
import { replay, remainingTasks, type Operation } from "../src/lib/day.ts";

test("Частичная выдача, долг и окончательная оплата", () => {
  const log: Operation[] = [{kind:"pay",id:41,amount:150},{kind:"ship",id:41,amount:2}];
  const state = replay(log);
  assert.equal(debt(state.items.find(o => o.id === 41)!),200);
  assert.equal(state.inventory[0].onHand,83);
  assert.equal(state.inventory[0].reserved,70);
  assert.throws(() => replay([...log,{kind:"pay",id:41,amount:201}]));
  assert.throws(() => replay([...log,{kind:"ship",id:41,amount:2}]));
  const done = replay([...log,{kind:"ship",id:41,amount:1},{kind:"pay",id:41,amount:300}]);
  assert.equal(debt(done.items.find(o => o.id === 41)!),0);
  assert.equal(remainingTasks(done.items,[]).length,2);
  assert.equal(stock[0].onHand,85);
});

test("Резерв ограничен свободным остатком, приёмка не дублируется", () => {
  const op = {kind:"reserve",id:49,product:0,customer:"Тест",amount:14} as const;
  const receipt = {kind:"receive",index:0} as const;
  assert.throws(() => replay([op]));
  assert.throws(() => replay([receipt,receipt]));
  assert.throws(() => replay([receipt,op,op]));
  assert.throws(() => replay([receipt,op,{kind:"ship",id:49,amount:1}]));
  const state = replay([receipt,op,{kind:"ready",id:49,amount:0},{kind:"ship",id:49,amount:14}]);
  assert.equal(state.inventory[0].onHand,371);
  assert.equal(state.inventory[0].reserved,72);
  assert.equal(state.items[0].status,"shipped");
});
