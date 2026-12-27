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
const check=(condition,label)=>{
  console.log(condition?"PASS":"FAIL",label);
  if (!condition) failures.push(label);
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

  await go("money");
  await button("Добавить расход").click();
  await input("Сумма, ₽").fill("0");
  await button("Записать расход").click();
  await page.locator(".ledger-expense [role=alert]").waitFor();
  await input("На что потратили").fill("Перевозка");
  await input("Сумма, ₽").fill("157");
  await button("Записать расход").click();
  check(await page.locator(".ledger-expense [role=alert]").count()===0,"No obsolete expense validation error");
  await button("Подтвердить расход").click();
  await page.getByText("Перевозка",{exact:true}).waitFor();
  await go("");
  check((await page.locator("main").innerText()).includes("157"),"Expense total before the first product");

  await externalChange({kind:"product",title:"Упаковка",sku:"low",min:1,price:98,onHand:10});
  await externalChange({kind:"product",title:"Короб",sku:"BOX-A",min:10,price:110,onHand:4});
  await externalChange({kind:"product",title:"Короб",sku:"BOX-B",min:8,price:125,onHand:2});
  await externalChange({kind:"purchase",title:"Тест",product:2,count:1});
  await button("История операций").click();
  await dialog.locator(".event-line").first().waitFor();
  const journal=await dialog.innerText();
  check(!journal.includes("undefined") && journal.includes("Короб"),"History resolves products added in another tab");
  await closeDialog();
  await go("");
  await input("Поиск товара").fill("low");
  await button("Найти товар").click();
  await input("Поиск товаров").waitFor();
  check(await input("Поиск товаров").inputValue()==="low" && await page.locator(".ledger-product").count()===1 &&
    (await page.locator(".ledger-product").first().innerText()).includes("Упаковка"),"SKU low does not activate the low-stock filter");

  await go("purchases");
  check((await page.locator(".ledger-supply").innerText()).includes("BOX-B"),"Receipt identifies the correct SKU");
  await go("stock");
  await button("Что докупить").click();
  await button("Оформить закупку").first().click();
  await button("Исправить остаток").click();
  await dialog.getByRole("combobox").selectOption("1");
  await input("Фактический остаток, шт.").fill("10");
  await input("Причина").fill("Пересчёт");
  await button("Проверить изменение").click();
  await button("Подтвердить изменение").click();
  await dialog.getByText(/Остаток изменён/).waitFor();
  await closeDialog();
  if (await button("Что докупить").getAttribute("aria-expanded")==="false") await button("Что докупить").click();
  check(await button("Оформить закупку").count()===1 && await button("Оформить закупку").first().isEnabled(),
    "Correcting a shortage releases the other purchase forms");

  await go("orders");
  await button("Новый заказ").click();
  await input("Клиент").fill("Первый заказ");
  await page.route("**/api/v1/warehouse", async route=>{
    const response=await route.fetch();
    assert.equal(response.status(),200);
    await route.abort("connectionreset");
  },{times:1});
  await button("Сохранить черновик").click();
  await dialog.getByRole("alert").waitFor();
  assert.equal((await state()).items.length,1);
  await externalChange({kind:"draft",customer:"Другой заказ",product:0,count:2});
  await button("Сохранить черновик").click();
  await page.waitForFunction(()=>!!document.querySelector(".order-customer") ||
    !!document.querySelector(".update-bar") ||
    document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes("ранее"));
  check(await dialog.count()===0 && (await page.locator(".update-bar").allTextContents()).join("").includes("ранее"),
    "Retry after a lost reply closes the form and explains that the operation was saved");
  assert.equal((await state()).items.length,2,"Duplicate draft");
  await externalChange({kind:"reserve",id:1});
  await go("tasks");
  await input("Найти поручение").fill("№ 0001");
  check(await page.locator(".line-task").count()===1,"Task search accepts the displayed order number");
  await go("orders");
  await input("Поиск по заказам").fill("Первый заказ");
  await input("Статус заказа").selectOption("picking");
  assert.equal(await page.locator("tbody tr").count(),1);
  await page.locator(".order-link").first().press("Enter");
  await dialog.locator(".order-customer").waitFor();
  check((await dialog.innerText()).includes("low"),"Order details identify the SKU");
  await closeDialog();
  await go("money");
  await externalChange({kind:"expense",title:"Другая запись",amount:42});
  await button("Добавить расход").click();
  await input("На что потратили").fill("Конфликт");
  await input("Сумма, ₽").fill("20");
  await button("Записать расход").click();
  await button("Подтвердить расход").click();
  await page.locator(".update-bar").waitFor();
  assert.equal((await state()).expenses.length,2,"Stale expense must be rejected");
  assert.equal(await page.getByText(/Записан расход/).count(),0);
  await button("Обновить").click();
  await page.getByText("Другая запись",{exact:true}).waitFor();
  await button("Выйти").click();
  await input("Логин").waitFor();
  assert.deepEqual(failures,[]);
  console.log("Workflow, retry, stale version and keyboard checks passed");
} finally {
  await browser.close();
}
