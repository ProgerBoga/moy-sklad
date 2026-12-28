// Destructive to test fixtures only. Use a fresh, disposable local warehouse.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";

const { E2E_BASE_URL: baseURL, E2E_LOGIN, E2E_PASSWORD, EDGE_PATH, E2E_SCREENSHOTS } = process.env;
assert.equal(new URL(baseURL).hostname,"localhost");
assert.equal(new URL(baseURL).protocol,"https:");
assert.ok(E2E_LOGIN && E2E_PASSWORD && process.env.FINANCE_DISPOSABLE === "1");
const browser = await chromium.launch({executablePath:EDGE_PATH,headless:true,args:["--disable-gpu"]});
const page = await browser.newPage({baseURL,viewport:{width:1366,height:840},ignoreHTTPSErrors:true});
page.setDefaultTimeout(7500);
const errors = [];
page.on("pageerror", e => errors.push(e.message));
const button = (name, parent = page) => parent.getByRole("button",{name,exact:true});
const click = name => button(name).click();
const fill = (name,value) => page.locator("input[name="+name+"]").fill(value);
const closed = () => page.locator(".sheet").first().waitFor({state:"detached"});
async function save() {
  await click("Продолжить");
  await click("Подтвердить");
  await closed();
}
async function capture(key) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth),key);
  if (E2E_SCREENSHOTS) await page.screenshot({path:join(E2E_SCREENSHOTS,"fin-"+key+".png"),animations:"disabled"});
}
try {
  await page.goto("/money");
  await fill("login", E2E_LOGIN);
  await fill("password", E2E_PASSWORD);
  await click("Войти");
  await button("Начать учёт").waitFor();
  const state = await page.evaluate(async () => (await fetch("/api/v1/warehouse")).json());
  assert.ok(!state.finance && !state.inventory.length && !state.items.length && !state.expenses.length);
  await click("Начать учёт");
  await click("Подтвердить");
  await click("Добавить счёт");
  await fill("name","Тестовая касса");
  await fill("amount","20000");
  await save();
  await click("Добавить контрагента");
  await fill("name","Тестовая компания");
  for (const name of ["buyer","supplier"]) await page.locator("input[name="+name+"]").check();
  await save();
  console.log("Account and party OK");
  await page.goto("/stock");
  await click("Добавить товар");
  await fill("title","Коробка");
  await fill("sku","BX-1");
  await fill("price","150");
  await click("Сохранить товар");
  await page.getByText("Коробка",{exact:true}).first().waitFor();
  await page.goto("/purchases");
  await click("Новая закупка");
  await page.locator("select[name=party]").selectOption({index:1});
  await fill("price","100");
  await page.locator("select[name=product]").selectOption({value:"0"});
  await fill("count","100");
  await click("Сохранить закупку");
  await click("Принять поставку");
  await click("Подтвердить приёмку");
  await click("Оплатить поставщику");
  const account = page.locator(".fin-form select[name=account]");
  await account.selectOption({index:1});
  assert.equal(await page.locator(".fin-form input[name=amount]").inputValue(),"10000");
  await save();
  console.log("Receipt and supplier payment OK");
  await click("Новый заказ");
  await page.locator(".order-create select[name=party]").selectOption({index:1});
  await page.locator(".order-create input[type=number]").fill("20");
  await click("Сохранить черновик");
  await click("Зарезервировать товар");
  await click("Заказ собран");
  await click("Выдать товар");
  await click("Подтвердить выдачу");
  await click("Принять оплату");
  await account.selectOption({index:1});
  await page.locator(".fin-form input[name=amount]").fill("2500");
  assert.equal(await page.locator(".fin-form input[name^=part-]").inputValue(),"2500");
  await save();
  console.log("Shipment and partial payment OK");
  await page.reload();
  await page.locator(".finance").waitFor();
  assert.match((await page.locator(".finance").innerText()).replace(/\s/g,""),/12500₽/);
  assert.match((await page.locator(".finance").innerText()).replace(/\s/g,""),/8000₽/);
  await capture("overview");
  await click("Финансовый результат");
  for (const [label, sum] of [["Выручка",3000],["Себестоимость продаж",2000],["Валовая прибыль",1000]]) {
    const row=page.locator(".fin-result").filter({hasText:label}).first();
    assert.ok((await row.innerText()).replace(/\s/g,"").includes(sum+"₽"),label);
  }
  await capture("profit");
  await click("Взаиморасчёты");
  assert.ok((await page.locator(".finance").innerText()).replace(/\s/g,"").includes("500₽"));
  await page.setViewportSize({width:390,height:844});
  for (const tab of ["Обзор","Денежные операции","Взаиморасчёты","Финансовый результат","Обмен с бухгалтерией"]) {
    await click(tab);
    await capture("mobile-"+tab.split(" ")[0]);
  }
  await click("Подготовить пакет");
  await click("Подтвердить");
  await closed();
  const received = page.waitForEvent("download");
  await click("Скачать JSON");
  const download=await received;
  const payload=JSON.parse(await readFile(await download.path(),"utf8"));
  if (E2E_SCREENSHOTS) await download.saveAs(join(E2E_SCREENSHOTS,"fin-example.json"));
  assert.equal(payload.format,"moy-sklad.finance/1");
  assert.deepEqual(payload.documents.map(d=>d.kind),["opening","receipt","supplier","shipment","customer"]);
  assert.equal(payload.documents[3].cost,200000);
  assert.equal(payload.documents[4].matches[0].doc,payload.documents[3].id);
  await page.getByText(/Выгружен/).first().waitFor();
  await click("Взаиморасчёты");
  await page.locator("select").first().selectOption({index:1});
  await page.getByText(/Сальдо по роли/).waitFor();
  await capture("mobile-party");
  await click("Денежные операции");
  await click("Новая операция");
  await page.locator(".fin-form select").first().selectOption("expense");
  await account.selectOption({index:1});
  await fill("amount","24,75");
  await fill("category","Доставка");
  await click("Сохранить черновик");
  await click("Подтвердить");
  await closed();
  await click("Изменить");
  await fill("amount","30,01");
  await save();
  await page.locator(".fin-events button").filter({hasText:"Доставка"}).first().click();
  await click("Отменить операцию");
  await fill("comment","Исправление тестовой выплаты");
  await click("Подтвердить");
  await closed();
  await page.reload();
  await page.locator(".finance").waitFor();
  assert.ok((await page.locator(".finance").innerText()).replace(/\s/g,"").includes("12500₽"));
  assert.deepEqual(errors,[]);
  console.log("Reports, reload, mobile tabs and linked JSON OK");
} catch (error) {
  console.error(errors,(await page.locator("body").innerText()).slice(-660));
  throw error;
} finally {
  await browser.close();
}
