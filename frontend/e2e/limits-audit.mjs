// Regression checks with a fresh, disposable warehouse. Never point at the user's site.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const { E2E_BASE_URL="https://localhost:8444", EDGE_PATH, TEST_SELF_SIGNED, E2E_LOGIN, E2E_PASSWORD }=process.env;
assert.equal(E2E_BASE_URL,"https://localhost:8444");
assert.ok(E2E_LOGIN && E2E_PASSWORD);

const browser=await chromium.launch({executablePath:EDGE_PATH,headless:true});
const page=await browser.newPage({baseURL:E2E_BASE_URL,locale:"ru-RU",ignoreHTTPSErrors:TEST_SELF_SIGNED==="1",reducedMotion:"reduce",viewport:{width:1440,height:940}});
page.setDefaultTimeout(7500);
const failures=[];
page.on("pageerror", e=>failures.push(e.message));
const button=name=>page.getByRole("button",{name,exact:true});
const input=name=>page.getByLabel(name,{exact:true});
const dialog=page.getByRole("dialog");
const go=async path=>{
  await page.goto("/"+path);
  await page.locator("main h1").waitFor();
};
async function state() {
  const response=await page.request.get("/api/v1/warehouse");
  assert.equal(response.status(),200);
  return response.json();
}
async function externalChange(action) {
  const {version}=await state();
  const token=(await (await page.request.get("/api/v1/session")).json()).csrfToken;
  const response=await page.request.post("/api/v1/warehouse",{
    data:{version,action}, headers:{Origin:E2E_BASE_URL,"X-CSRF-Token":token,"Idempotency-Key":crypto.randomUUID()}
  });
  assert.equal(response.status(),200);
}
async function closeDialog() {
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
}

try {
  await page.goto("/");
  await input("Логин").fill(E2E_LOGIN);
  await input("Пароль").fill(E2E_PASSWORD).catch(()=>{throw Error("Password field missing");});
  await button("Войти").click();
  await button("Мой профиль").waitFor();
  assert.equal((await state()).version,1,"Requires an empty disposable account");

  const price=999999999, count=99999;
  // Expected amounts are calculated independently with integer arithmetic.
  const due=BigInt(price)*BigInt(count);
  const title="Номенклатура".repeat(10);
  const sku="К9".repeat(32);
  await externalChange({kind:"product",title,sku,min:999999999,onHand:count,price});
  await externalChange({kind:"draft",customer:"Предприятие".repeat(6),product:0,count});
  await externalChange({kind:"reserve",id:1});
  await externalChange({kind:"ready",id:1});
  await externalChange({kind:"purchase",title,product:0,count});
  for(let i=1;i<=46;i++) await externalChange({kind:"expense",title:"Упаковка "+i,amount:i});
  await go("orders");
  await button("История операций").click();
  await dialog.locator(".event-line").first().waitFor();
  assert.equal(await dialog.locator(".event-line").count(),50);
  await button("Показать ещё").click();
  await dialog.locator(".event-line").nth(50).waitFor();
  assert.equal(new Set(await dialog.locator(".event-line strong").allTextContents()).size,51);
  await closeDialog();
  console.log("Journal pagination 51/51");
  await page.locator(".order-link").first().click();
  await button("Выдать товар").click();
  await input("Количество, шт.").fill("100000");
  await button("Подтвердить выдачу").click();
  await dialog.getByRole("alert").waitFor();
  assert.equal((await state()).inventory[0].onHand,count);
  await input("Количество, шт.").fill(String(count));
  await button("Подтвердить выдачу").click();
  await button("Принять оплату").click();
  assert.equal(await input("Сумма, ₽").inputValue(),String(due));
  await input("Сумма, ₽").fill(String(due+1n));
  await button("Подтвердить оплату").click();
  await dialog.getByRole("alert").waitFor();
  assert.equal((await state()).items[0].paid,0);
  await input("Сумма, ₽").fill(String(due));
  await button("Подтвердить оплату").click();
  await dialog.getByText("Заказ выдан и оплачен",{exact:true}).waitFor();
  await closeDialog();
  const data=await state();
  assert.equal(data.inventory[0].reserved,0);
  assert.equal(data.inventory[0].onHand,0);
  assert.equal(BigInt(data.items[0].paid),due);
  assert.equal(data.version,54);
  console.log("Over-shipment and overpayment rejected, full settlement",String(due));
  for (const path of ["","stock","purchases","orders","reports","money","partners","documents"]) {
    await go(path);
    for(const width of [1440,390,320]) {
      await page.setViewportSize({width,height:900});
      const delta=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
      if (delta) failures.push(path+" "+width+" overflow "+delta);
      if (["reports","orders"].includes(path)) {
        const amount=await page.locator("tbody td.amount").first().innerText();
        assert.equal(amount.replace(/\D/g,""),String(due));
      }
      if(path==="money"){
        const amounts=await page.locator(".ledger-totals dd").allInnerTexts();
        assert.deepEqual(amounts.map(v=>v.replace(/\D/g,"")),[String(due),"1081",String(due-1081n),"0"]);
      }
    }
  }
  await page.setViewportSize({width:1440,height:940});
  await button("Выйти").click();
  await input("Логин").waitFor();
  assert.deepEqual(failures,[]);
  console.log("Large values, long names and narrow screens OK");
} finally {
  await browser.close();
}
