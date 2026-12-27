// Disposable empty warehouse. Run write once, restart services, then run read.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright";

const phase = process.argv[2];
const { EDGE_PATH, E2E_BASE_URL = "https://localhost:8444", E2E_LOGIN, E2E_PASSWORD,
  E2E_SCREENSHOTS, TEST_SELF_SIGNED } = process.env;
assert.ok(["write", "read"].includes(phase), "Usage: node e2e/live.mjs write|read");
assert.ok(E2E_LOGIN && E2E_PASSWORD, "Set E2E_LOGIN and E2E_PASSWORD");
const target = new URL(E2E_BASE_URL);
assert.equal(target.origin, "https://localhost:8444", "Use the isolated test server");
if (TEST_SELF_SIGNED === "1") assert.ok(["localhost", "127.0.0.1"].includes(target.hostname));

const browser = await chromium.launch({ executablePath: EDGE_PATH, headless: true });
try {
  const page = await browser.newPage({
    baseURL: E2E_BASE_URL,
    viewport: { width: 1440, height: 900 },
    ignoreHTTPSErrors: TEST_SELF_SIGNED === "1",
  });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const fill = (name, value) => page.getByLabel(name, { exact: true }).fill(value);
  const visible = text => page.getByText(text, { exact: true }).first().waitFor();
  const screenshot = async name => {
    if (E2E_SCREENSHOTS) await page.screenshot({
      path: join(E2E_SCREENSHOTS, phase + "-" + name + ".png"), fullPage: true,
    });
  };
  const product = "Коннектор К-10";
  const client = "Тестовая мастерская";
  const expense = "Упаковка К-10";
  await page.goto("/stock");
  await page.getByLabel("Логин").waitFor();
  await screenshot("login");
  await fill("Логин", E2E_LOGIN);
  await fill("Пароль", E2E_PASSWORD);
  await click("Войти");
  await page.getByRole("button", { name: "Мой профиль" }).waitFor();

  if (phase === "write") {
    await page.goto("/stock");
    await click("Добавить товар");
    await fill("Название товара", product);
    await fill("Артикул", "E2E-K10");
    await fill("Цена продажи, ₽", "100");
    await fill("Сейчас на складе, шт.", "0");
    await click("Сохранить товар");
    await visible(product);

    await page.goto("/purchases");
    await click("Новая закупка");
    await fill("Поставщик", "Тестовый поставщик");
    await page.getByRole("combobox",{name:/^Товар/}).selectOption({ label: product + " · E2E-K10" });
    await fill("Количество, шт.", "10");
    await click("Сохранить закупку");
    await click("Принять поставку");
    await click("Подтвердить приёмку");
    await visible("Принято 10 шт.");

    await page.goto("/orders");
    await click("Новый заказ");
    await fill("Клиент", client);
    await page.getByRole("combobox",{name:/^Товар/}).selectOption({ label: product + " · E2E-K10" });
    await fill("Количество, шт.", "7");
    await click("Сохранить черновик");
    await click("Зарезервировать товар");

    await click("Заказ собран");
    await click("Выдать товар");
    await fill("Количество, шт.", "4");
    await click("Подтвердить выдачу");
    await click("Принять оплату");
    await fill("Сумма, ₽", "250");
    await click("Подтвердить оплату");
    await page.getByRole("dialog").locator("dd").filter({ hasText: /^150\s*₽$/ }).waitFor();

    await page.goto("/money");
    await click("Добавить расход");
    await fill("На что потратили", expense);
    await fill("Сумма, ₽", "30");
    await click("Записать расход");
    await click("Подтвердить расход");
    await visible(expense);
  }

  await page.goto("/stock");
  await visible(product);
  await visible("На складе 6 · В резерве 3");
  await visible("Доступно 3 шт.");
  await screenshot("stock");
  await page.goto("/purchases");
  await visible("Принято 10 шт.");
  await page.goto("/orders");
  await page.getByRole("row").filter({ hasText: client }).getByRole("button").click();
  const checkValue = async (label, value) => {
    const dd = page.getByText(label, { exact: true }).and(page.locator("dt")).locator("xpath=following-sibling::dd[1]");
    assert.equal((await dd.innerText()).replace(/\s+/gu, " ").trim(), value, label);
  };
  await checkValue("Выдано", "4 из 7 шт.");
  await checkValue("Стоимость выданного", "400 ₽");
  await checkValue("Получено", "250 ₽");
  await checkValue("Клиент должен", "150 ₽");
  await screenshot("order");

  await page.goto("/money");
  await visible(expense);
  await checkValue("Получено от клиентов", "250 ₽");
  await checkValue("Потрачено", "30 ₽");
  await checkValue("Приход минус расходы", "220 ₽");
  await checkValue("Нам должны", "150 ₽");
  await screenshot("money");
  await click("Мой профиль");
  await click("Выйти");
  await page.getByLabel("Логин", { exact: true }).waitFor();
  assert.equal((await page.request.get("/api/v1/warehouse")).status(), 401);
  assert.deepEqual(errors, []);
  console.log("Live warehouse OK", phase);
} finally {
  await browser.close();
}
