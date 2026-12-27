// Writes a product and a purchase. Use a fresh, disposable owner on port 8444.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright";

const { EDGE_PATH, E2E_BASE_URL = "https://localhost:8444", E2E_LOGIN, E2E_PASSWORD,
  E2E_SCREENSHOTS, TEST_SELF_SIGNED } = process.env;
assert.equal(E2E_BASE_URL, "https://localhost:8444", "Use only the disposable local test instance");
assert.ok(E2E_LOGIN && E2E_PASSWORD, "Set E2E_LOGIN and E2E_PASSWORD");

const product = "Коробка для отправки";
const supplier = "Тестовый поставщик";
const browser = await chromium.launch({ executablePath: EDGE_PATH, headless: true });
const button = (root, name) => root.getByRole("button", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const errors = [];

async function signIn() {
  const page = await browser.newPage({
    baseURL: E2E_BASE_URL, viewport: { width: 1440, height: 900 }, locale: "ru-RU",
    reducedMotion: "reduce", ignoreHTTPSErrors: TEST_SELF_SIGNED === "1",
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => errors.push(e.name));
  await page.route("**/*", route => new URL(route.request().url()).origin === E2E_BASE_URL
    ? route.continue() : route.abort());
  await page.goto("/stock");
  await field(page, "Логин").fill(E2E_LOGIN);
  await field(page, "Пароль").fill(E2E_PASSWORD).catch(() => {
    throw new Error("Could not fill the password field");
  });
  await button(page, "Войти").click();
  await button(page, "Добавить товар").waitFor();
  return page;
}

async function signOut(page) {
  await button(page, "Мой профиль").click();
  await button(page.getByRole("dialog"), "Выйти").click();
  await field(page, "Логин").waitFor();
  await page.close();
}

async function warehouse(page) {
  return page.evaluate(async () => {
    const response = await fetch("/api/v1/warehouse", { cache: "no-store", redirect: "error" });
    if (!response.ok) throw new Error("Warehouse HTTP " + response.status);
    return response.json();
  });
}

async function checkPurchase(page) {
  await page.getByText("Поставки хватит", { exact: true }).waitFor();
  await page.getByText("В пути 10 шт.", { exact: true }).waitFor();
  assert.equal(await button(page, "Оформить закупку").count(), 0);
  const { inventory, purchases, received } = await warehouse(page);
  assert.equal(inventory.length, 1);
  assert.equal(inventory[0].onHand, 2);
  assert.equal(inventory[0].reserved, 0);
  assert.equal(inventory[0].min, 12);
  assert.equal(received.length, 0);
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0].title, supplier);
  assert.equal(purchases[0].product, 0);
  assert.equal(purchases[0].count, 10);
  assert.equal(purchases[0].status, "В пути");
}

try {
  const page = await signIn();
  const initial = await warehouse(page);
  for (const key of ["inventory", "purchases", "items", "expenses", "received"]) {
    assert.equal(initial[key].length, 0, "Expected an empty warehouse before writing");
  }
  await button(page, "Добавить товар").click();
  await field(page, "Название товара").fill(product);
  await field(page, "Артикул").fill("E2E-R12");
  await field(page, "Цена продажи, ₽").fill("100");
  await field(page, "Сейчас на складе, шт.").fill("2");
  await field(page, "Минимальный запас, шт.").fill("12");
  await button(page, "Сохранить товар").click();
  await button(page, "Что докупить").waitFor();

  for (const width of [1440, 390]) {
    if (width === 390) {
      await page.setViewportSize({ width, height: 844 });
      await page.reload();
    }
    await button(page, "Что докупить").click();
    await page.getByText("Докупить 10 шт.", { exact: true }).waitFor();
    await button(page, "Оформить закупку").click();
    await field(page, "Поставщик").waitFor();
    assert.equal(await field(page, "Количество, шт.").inputValue(), "10");
    assert.ok(await page.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth <= window.innerWidth;
    }), "Horizontal overflow at " + width);
    if (E2E_SCREENSHOTS) await page.screenshot({
      path: join(E2E_SCREENSHOTS, "restock-" + width + ".png"), fullPage: true,
      mask: [page.locator("input[name=login], input[type=password]"), page.locator(".profile").filter({hasNot:page.getByText("Test",{exact:true})})],
    });
  }
  assert.equal((await warehouse(page)).purchases.length, 0);
  await field(page, "Поставщик").fill(supplier);
  await button(page, "Сохранить закупку").click();
  await page.getByText(/Закупка сохранена/).waitFor();
  await checkPurchase(page);
  await signOut(page);

  const fresh = await signIn();
  await button(fresh, "Что докупить").click();
  await checkPurchase(fresh);
  await signOut(fresh);
  assert.deepEqual(errors, []);
  console.log("Restock OK: 1440 and 390 px, one pending purchase, unchanged stock, fresh sign-in");
} finally {
  await browser.close();
}
