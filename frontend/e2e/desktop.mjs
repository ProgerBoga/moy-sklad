// On this installation the desktop bridge selects warehouse_test for this test.
// Expects the product and pending purchase left by restock.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";
import { openWindow, origin } from "../../desktop.cjs";

const {TEST_STORAGE,E2E_LOGIN,E2E_PASSWORD,E2E_SCREENSHOTS}=process.env;
assert.ok(TEST_STORAGE && E2E_LOGIN && E2E_PASSWORD);
const {context,page,closed} = await openWindow({
  storage:TEST_STORAGE, headless:!process.argv.includes("--window"), test:true,
});
const button = name=>page.getByRole("button",{name,exact:true});
page.setDefaultTimeout(9000);
const errors=[];
page.on("pageerror",err=>errors.push(err.name));
try {
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  assert.equal(await page.evaluate(async ()=>(await fetch("/api/v1/warehouse")).status),401);
  assert.equal(await page.evaluate(async ()=>
    fetch("https://example.invalid/blocked").then(()=>false,()=>true)),true);
  await page.getByLabel("Логин",{exact:true}).fill(E2E_LOGIN);
  await page.getByLabel("Пароль",{exact:true}).fill(E2E_PASSWORD).catch(()=>{throw Error("Password field is missing");});
  await button("Войти").click();
  await button("Мой профиль").waitFor();
  assert.equal((await context.cookies(origin)).length,0,"The session belongs only to the API process");
  await page.goto(origin+"/stock");
  await button("Что докупить").click();
  await page.getByText("Поставки хватит",{exact:true}).waitFor();
  if (E2E_SCREENSHOTS) await page.screenshot({path:join(E2E_SCREENSHOTS,"stock-window.png"),fullPage:true});
  await page.goto(origin+"/purchases");
  await button("Принять поставку").click();
  await button("Подтвердить приёмку").click();
  await page.getByText("Принято 10 шт.",{exact:true}).waitFor();
  await page.goto(origin+"/stock");
  await page.getByText("Доступно 12 шт.",{exact:true}).waitFor();
  assert.equal(await button("Что докупить").count(),0);
  await button("Выйти").click();
  await page.getByLabel("Логин",{exact:true}).waitFor();
  assert.equal(await page.evaluate(async ()=>(await fetch("/api/v1/warehouse")).status),401);
  assert.deepEqual(errors,[]);
  console.log("Desktop OK: isolated transport, login, incoming order, receipt, stock, logout");
} finally {
  await page.close();
  await closed;
}
