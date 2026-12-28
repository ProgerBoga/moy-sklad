import test from "node:test";
import assert from "node:assert/strict";
import { parseRub, report, rub, type Book, type Entry } from "../src/lib/finance.ts";

const start = "2026-03-01", end = "2026-03-02";

function example(paid: number): Book {
  function row(id: string, kind: Entry["kind"], amount: number, fields: Partial<Entry>): Entry {
    return {id, kind, amount, date:start, actor:"А", created:start, comment:"", ...fields};
  }
  return {
    start, accounts:[{id:"a", name:"Касса", active:true, type:"cash"}], parties:[], drafts:[], packages:[],
    stock:[{sku:"x", title:"Коробка", count:80, value:800_000}],
    events:[
      row("1","opening",2_000_000,{account:"a"}),
      row("2","receipt",1_000_000,{side:"supplier"}),
      row("3","supplier",1_000_000,{account:"a",matches:[{doc:"2",payment:"3",amount:1_000_000}]}),
      row("4","shipment",300_000,{side:"buyer",due:start,cost:200_000}),
      row("5","customer",paid,{account:"a",date:end,matches:[{doc:"4",payment:"5",amount:paid}]}),
    ]
  };
}

for (const paid of [300_000, 250_000]) {
  test("Выручка, поток и долг при оплате " + rub(paid), () => {
    const book = example(paid);
    const r = report(book,start,end);
    assert.deepEqual([r.revenue,r.cost,r.gross,r.result],[300_000,200_000,100_000,100_000]);
    assert.equal(r.margin?.toFixed(2),"33.33");
    assert.equal(r.flow,paid - 1_000_000);
    assert.equal(r.accounts[0].balance,1_000_000 + paid);
    assert.deepEqual(r.docs.map(d=>d.debt),[0,300_000-paid]);
    assert.equal(r.docs[1].overdue,paid<300_000);
    assert.equal(report(book,start,start).docs[1].debt,300_000);
    const second = report(book,end,end);
    assert.equal(second.accounts[0].opening,1_000_000);
    assert.equal(second.accounts[0].inflow,paid);
    assert.equal(second.result,0);
    assert.equal(second.margin,null);
  });
}

test("Неизвестная стоимость не создаёт прибыль", () => {
  const b = example(250_000);
  b.events[3].cost = null;
  const r = report(b,start,end);
  assert.deepEqual([r.cost,r.gross,r.margin,r.result],[null,null,null,null]);
});

test("Перевод, повреждённый возврат, возврат денег и отмена расхода", () => {
  const b=example(300_000);
  b.accounts.push({id:"b",name:"Банк",active:true,type:"bank"});
  const e = {actor:"А",date:end,created:end,comment:""};
  b.events.push(
    {...e,id:"6",kind:"transfer",account:"a",to:"b",amount:100_000},
    {...e,id:"7",kind:"return",source:"4",amount:15_000,cost:10_000,damaged:true,
      matches:[{doc:"4",payment:"5",amount:-15_000}]},
    {...e,id:"8",kind:"customerRefund",source:"5",account:"a",amount:10_000},
    {...e,id:"9",kind:"expense",account:"b",amount:9_000},
    {...e,id:"10",kind:"reverse",account:"b",originalKind:"expense",source:"9",amount:-9_000},
  );
  const r=report(b,start,end);
  assert.deepEqual([r.revenue,r.cost,r.gross,r.expenses,r.result],[285_000,190_000,95_000,10_000,85_000]);
  assert.equal(r.flow,-710_000);
  assert.equal(r.payments[1].available,5_000);
  assert.equal(r.docs[1].debt,0);
  assert.deepEqual(r.accounts.map(a=>a.balance),[1_190_000,100_000]);
});

test("Ввод целых копеек без округления дробной части",()=>{
  assert.equal(parseRub("10 002,07"),1_000_207);
  assert.equal(parseRub("0.29"),29);
  for (const invalid of ["-1","1e4","3.777","", "9999999999999999"]) assert.equal(parseRub(invalid),null);
});
