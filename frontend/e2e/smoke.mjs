import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { chromium } from "playwright";

const baseURL = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
const timeout = Number(process.env.E2E_TIMEOUT_MS || 15000);
let browser;

before(async () => {
  const options = { headless: true, timeout: Math.max(120000, timeout) };
  if (process.platform === "win32") options.args = ["--disable-gpu"];
  if (process.env.EDGE_PATH) options.executablePath = process.env.EDGE_PATH;
  else if (process.platform === "win32") options.channel = "msedge";
  browser = await chromium.launch(options);
});
after(async () => browser?.close());

async function checkWidth(page, section) {
  const overflow = await page.evaluate(async () => {
    await document.fonts.ready;
    return document.documentElement.scrollWidth - document.documentElement.clientWidth;
  });
  assert.equal(overflow, 0, `Горизонтальная прокрутка в разделе «${section}»`);
}

async function checkChart(page) {
  const period = page.getByRole("combobox", { name: "Период продаж" });
  const chart = page.getByRole("slider", { name: "Продажи по дням" });
  assert.equal(await period.inputValue(), "7");
  assert.equal(await chart.getAttribute("max"), "6");
  await period.selectOption({ label: "30 дней" });
  await chart.and(page.locator('[max="29"]')).waitFor({ state: "attached" });
  await chart.press("ArrowLeft");
  assert.equal(await chart.inputValue(), "28");
}

async function checkOrder(page) {
  const search = page.getByRole("button", { name: "Поиск", exact: true });
  await search.focus();
  await page.keyboard.press("Control+k");
  const finder = page.getByRole("dialog", { name: "Поиск" });
  const query = finder.getByRole("textbox", { name: "Поиск по складу" });
  await query.fill("несуществующий товар");
  await finder.getByText("Ничего не найдено").waitFor();
  await query.fill("41");
  await finder.getByRole("button", { name: /№\s*0*41\b/ }).click();

  const card = page.getByRole("dialog", { name: /Заказ №\s*0*41\b/ });
  await card.getByRole("heading", { name: "Выдача и оплата" }).waitFor();
  const facts = await card.locator("dt").evaluateAll(terms => Object.fromEntries(
    terms.map(term => [term.innerText, term.nextElementSibling.innerText.replace(/\s+/g, " ")])
  ));
  assert.equal(facts["Выдано"], "4 из 7 шт.");
  assert.equal(facts["Осталось выдать"], "3 шт.");
  assert.equal(facts["Получено"], "250 ₽");
  assert.equal(facts["Клиент должен"], "150 ₽");
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await search.and(page.locator(":focus")).waitFor();
}

async function checkStockSearch(page) {
  const search = page.getByRole("button", { name: "Поиск", exact: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    await search.click();
    const field = page.getByRole("textbox", { name: "Поиск по складу" });
    await field.waitFor();
    await field.and(page.locator(":focus")).waitFor();
    await field.fill("BX-120");
    await page.getByRole("button", { name: /Коробка .*BX-120/ }).click();
    const filter = page.getByRole("textbox", { name: "Поиск товаров" });
    await page.getByText("BX-120", { exact: true }).waitFor();
    assert.equal(await filter.inputValue(), "BX-120");
    await filter.fill("SK-302");
    await page.getByText("SK-302", { exact: true }).waitFor();
  }
}

async function checkDraft(page, narrow) {
  const customer = "Тестовый клиент";
  await page.getByRole("button", { name: "Новый заказ" }).click();
  const form = page.getByRole("dialog", { name: "Новый заказ" });
  await form.getByRole("textbox", { name: "Клиент" }).fill(customer);
  const quantity = form.getByRole("spinbutton", { name: /Количество/ });
  const submit = form.getByRole("button", { name: "Сохранить черновик" });
  await quantity.fill("0");
  await submit.click();
  assert.ok(await quantity.evaluate(field => field.validity.rangeUnderflow));
  await quantity.fill("2");
  await submit.click();
  const dialog = page.getByRole("dialog", { name: /Заказ №/ });
  await dialog.getByText("Черновик", { exact: true }).waitFor();
  await dialog.getByRole("heading", { name: customer }).waitFor();
  await dialog.getByRole("button", { name: "Закрыть" }).click();

  if (narrow) await page.getByRole("button", { name: "Открыть меню" }).click();
  await page.getByRole("link", { name: "Продажи", exact: true }).click();
  await page.getByRole("heading", { level: 1, name: "Продажи" }).waitFor();
  assert.equal(new URL(page.url()).pathname, "/orders");
  const drafts = page.getByRole("combobox", { name: "Статус заказа" });
  await drafts.selectOption({ label: "Черновик" });
  const row = page.getByRole("main").getByText(customer, { exact: true });
  await row.waitFor();
  await checkWidth(page, "Продажи");
  await page.reload();
  await drafts.waitFor();
  assert.equal(await row.count(), 0, "Демо-черновик сохранился после перезагрузки");
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Рабочий день владельца при ширине ${viewport.width} px`, async t => {
    const page = await browser.newPage({ viewport, baseURL, locale: "ru-RU" });
    t.after(() => page.close());
    page.setDefaultTimeout(timeout);
    page.setDefaultNavigationTimeout(Math.max(120000, timeout));
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => {
      if (message.type() === "error") errors.push(message.text());
    });

    const response = await page.goto("/", { waitUntil: "domcontentloaded" });
    assert.equal(response.status(), 200);
    console.log(viewport.width, "HTTP", response.status(), await page.title());
    if (process.env.E2E_SCREENSHOTS) {
      await page.screenshot({
        path: `${process.env.E2E_SCREENSHOTS}/first-${viewport.width}.png`,
        animations: "disabled",
      });
    }
    await page.getByRole("heading", { level: 1, name: "Сегодня" }).waitFor();
    await checkWidth(page, "Сегодня");
    if (process.env.E2E_SCREENSHOTS) {
      await page.screenshot({
        path: `${process.env.E2E_SCREENSHOTS}/today-${viewport.width}.png`,
        fullPage: true,
        animations: "disabled",
      });
    }
    await checkChart(page);
    console.log(viewport.width, "График проверен");
    await checkOrder(page);
    console.log(viewport.width, "Карточка заказа проверена");
    await checkStockSearch(page);
    await checkDraft(page, viewport.width === 390);
    assert.deepEqual(errors, []);
  });
}

for (const width of [1440,390]) {
  test("Выдача, оплата, расход и приёмка · " + width, async t => {
    const page = await browser.newPage({viewport:{width,height:844},baseURL,locale:"ru-RU"});
    t.after(() => page.close());
    page.setDefaultTimeout(7500);
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    const button = (name, root = page) => root.getByRole("button",{name,exact:true});
    const card = page.getByRole("dialog");
    await page.goto("/");
    await button("Выдать товар").click();
    await page.getByRole("button",{name:/Морозов/}).click();
    await button("Выдать товар",card).click();
    const amount = card.getByRole("spinbutton");
    await amount.fill("4");
    await button("Подтвердить выдачу",card).click();
    await card.getByRole("alert").waitFor();
    await amount.fill("3");
    await button("Подтвердить выдачу",card).click();
    await button("Принять оплату",card).click();
    assert.equal(await amount.inputValue(),"450");
    await button("Подтвердить оплату",card).click();
    await card.getByText("Заказ выдан и оплачен").waitFor();
    await page.keyboard.press("Escape");
    await checkWidth(page,"Отгрузки");
    await page.goto("/money");
    await page.getByText("178 200 ₽",{exact:true}).first().waitFor();
    await button("Добавить расход").click();
    await page.getByLabel("На что потратили").fill("Доставка");
    await page.getByLabel("Сумма, ₽").fill("200");
    await button("Записать расход").click();
    await button("Подтвердить расход").click();
    await page.getByText("178 000 ₽",{exact:true}).waitFor();
    await checkWidth(page,"Деньги");
    await page.goto("/purchases");
    await button("Принять поставку").first().click();
    await button("Подтвердить приёмку").click();
    await button("Проверить остаток").click();
    await page.getByText(/На складе 382/).waitFor();
    await page.getByText(/Доступно 313/).waitFor();
    await button("Новый заказ").click();
    await card.getByLabel("Клиент").fill("Учебный заказ");
    await button("Сохранить черновик",card).click();
    await button("Зарезервировать товар",card).click();
    await button("Заказ собран",card).click();
    await button("Выдать товар",card).click();
    await button("Подтвердить выдачу",card).click();
    await button("Принять оплату",card).click();
    await button("Подтвердить оплату",card).click();
    await card.getByText("Заказ выдан и оплачен").waitFor();
    await button("Закрыть",card).click();
    await page.reload();
    await page.getByText(/На складе 381/).waitFor();
    await checkWidth(page,"Остатки");
    assert.deepEqual(errors,[]);
  });
}
