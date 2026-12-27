// Writes test data. Requires a new, empty owner warehouse on localhost:8444.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const { EDGE_PATH, E2E_BASE_URL = "https://localhost:8444", E2E_LOGIN, E2E_PASSWORD,
  TEST_SELF_SIGNED } = process.env;
assert.equal(E2E_BASE_URL, "https://localhost:8444", "Use the disposable local instance only");
assert.ok(E2E_LOGIN && E2E_PASSWORD, "Set E2E_LOGIN and E2E_PASSWORD");

const actions = [
  { kind: "product", sku: "P-137", title: "Папка", price: 137, onHand: 20, min: 10 },
  { kind: "product", sku: "K-1234", title: "Комплект", price: 1234, onHand: 12, min: 6 },
  { kind: "purchase", product: 0, title: "Бумага", count: 1 },
  { kind: "draft", customer: "Альфа", product: 0, count: 9 },
  { kind: "reserve", id: 1 }, { kind: "ready", id: 1 },
  { kind: "ship", id: 1, amount: 2 }, { kind: "pay", id: 1, amount: 120 },
  { kind: "ship", id: 1, amount: 3 }, { kind: "pay", id: 1, amount: 205 },
  { kind: "draft", customer: "Бета", product: 1, count: 3 },
  { kind: "reserve", id: 2 }, { kind: "ready", id: 2 }, { kind: "ship", id: 2, amount: 3 },
  { kind: "draft", customer: "Вега", product: 1, count: 3 },
  { kind: "reserve", id: 3 }, { kind: "ready", id: 3 },
  { kind: "draft", customer: "Гамма", product: 0, count: 3 },
  { kind: "reserve", id: 4 },
  { kind: "draft", customer: "Дельта", product: 1, count: 8 },
  { kind: "expense", title: "Упаковка", amount: 300 },
  { kind: "expense", title: "Доставка", amount: 1300 },
];

async function seed(page) {
  await page.evaluate(async commands => {
    if (location.origin !== "https://localhost:8444") throw new Error("Wrong instance");
    async function api(path, options = {}) {
      const response = await fetch("/api/v1/" + path, { cache: "no-store", redirect: "error", ...options });
      if (!response.ok) throw new Error(path + " HTTP " + response.status);
      return response.json();
    }
    const user = await api("session");
    if (user.role !== "owner" || !user.csrfToken) throw new Error("Disposable owner required");
    let data = await api("warehouse");
    const empty = ["inventory", "items", "expenses", "purchases", "received"]
      .every(key => Array.isArray(data[key]) && data[key].length === 0);
    if (!empty || data.version !== 1) throw new Error("Refusing to write to an existing warehouse");
    for (const action of commands) {
      const version = data.version;
      data = await api("warehouse", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": user.csrfToken,
          "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({ version, action }),
      });
      if (data.version !== version + 1) throw new Error("Unexpected version after " + action.kind);
    }
  }, actions);
}

// Fixed expectations, independent of the frontend selectors' calculations and API results.
const sales = [
  ["№ 0001", "Альфа", "Выдан частично", 1233],
  ["№ 0002", "Бета", "Отгружен", 3702],
  ["№ 0003", "Вега", "К отгрузке", 3702],
  ["№ 0004", "Гамма", "В сборке", 411],
  ["№ 0005", "Дельта", "Черновик", 9872],
];
const issued = [
  ["№ 0001", "Альфа", "Выдан частично", 685],
  ["№ 0002", "Бета", "Отгружен", 3702],
];
const failures = [];
const clean = value => value.replace(/\s+/gu, " ").trim().replace(/−/gu, "-");
const button = (root, name) => root.getByRole("button", { name, exact: true });

async function textOf(locator) {
  await locator.waitFor({ state: "visible" });
  return clean(await locator.innerText());
}

async function facts(root, expected) {
  for (const [label, value] of Object.entries(expected)) {
    const term = root.getByText(label, { exact: true }).and(root.locator("dt"));
    assert.equal(await textOf(term.locator("xpath=following-sibling::*[1][self::dd]")), value, label);
  }
}

async function checkTable(page, expected, total) {
  const rows = page.locator(".order-list tbody tr");
  assert.equal(await rows.count(), expected.length);
  const actual = [];
  for (const row of await rows.all()) {
    const price = await textOf(row.locator("td.amount"));
    assert.match(price, /^\d+(?: \d{3})* ₽$/u);
    actual.push([await textOf(row.locator(".order-link")), await textOf(row.locator("td").nth(1)),
      await textOf(row.locator(".status")), Number(price.replace(/[ ₽]/gu, ""))]);
  }
  const sum = actual.reduce((result, row) => result + row[3], 0);
  const route = new URL(page.url()).pathname;
  console.log(route, "table sum", sum, "expected", total);
  if (sum !== total) failures.push(route + " table sum " + sum + " ₽, expected " + total + " ₽");
  assert.deepEqual(actual.sort((a, b) => a[0].localeCompare(b[0])), expected);
}

async function partialOrder(page, opener) {
  await opener.click();
  const dialog = page.getByRole("dialog");
  assert.equal(await textOf(dialog.locator(".order-customer h2")), "Альфа");
  await facts(dialog, {
    "Товар": "Папка", "В заказе": "9 шт. × 137 ₽", "Сумма заказа": "1 233 ₽",
    "Выдано": "5 из 9 шт.", "Осталось выдать": "4 шт.", "Стоимость выданного": "685 ₽",
    "Получено": "325 ₽", "Клиент должен": "360 ₽",
  });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
}

async function overview(page) {
  for (const [name, value, hint] of [
    ["Продажи", "4 387 ₽", "По выданным товарам"], ["Получено", "325 ₽", "Расходы: 1 600 ₽"],
    ["К выдаче", "2", "Осталось 7 шт."], ["Нам должны", "4 062 ₽", "Заказов с долгом: 2"],
  ]) {
    const metric = page.locator(".metric").filter({ hasText: name });
    assert.equal(await textOf(metric.locator("strong")), value, name);
    assert.equal(await textOf(metric.locator("small")), hint, name);
  }
  await facts(page.locator(".warehouse-copy"), {
    "Наименований": "2", "Свободно": "14 шт.", "В резерве": "10 шт.",
  });
  const alert = page.locator(".attention .alert").filter({ hasText: "Заканчиваются товары" });
  assert.equal(await textOf(alert.locator("small")), "Ниже минимума: 1");
}

async function stock(page) {
  const products = page.locator(".ledger-product");
  assert.equal(await products.count(), 2);
  for (const [title, price, onHand, reserved, free, min] of [
    ["Папка", "137 ₽", 15, 7, 8, 10], ["Комплект", "1 234 ₽", 9, 3, 6, 6],
  ]) {
    const product = products.filter({ hasText: title });
    for (const line of ["На складе " + onHand + " · В резерве " + reserved, price + " / шт.",
      "Доступно " + free + " шт.", "Минимум " + min + " шт."]) {
      await product.getByText(line, { exact: true }).waitFor();
    }
  }
  await page.getByRole("checkbox", { name: "Ниже минимума" }).check();
  assert.equal(await products.count(), 1);
  await products.getByText("Папка", { exact: true }).waitFor();
  await button(page, "Что докупить").click();
  const suggestion = page.locator("#restock-list .restock-item");
  assert.equal(await suggestion.count(), 1);
  for (const line of ["Папка", "Минимум 10 шт.", "Доступно 8 шт.", "В пути 1 шт.", "Докупить 1 шт."]) {
    await suggestion.getByText(line, { exact: true }).waitFor();
  }
}

async function orders(page) {
  await checkTable(page, sales, 18920);
  await partialOrder(page, button(page, "Открыть заказ № 0001"));
}

async function money(page) {
  await facts(page.locator(".ledger-totals"), {
    "Получено от клиентов": "325 ₽", "Потрачено": "1 600 ₽",
    "Приход минус расходы": "-1 275 ₽", "Нам должны": "4 062 ₽",
  });
  const debt = page.locator(".ledger-debt");
  assert.equal(await debt.count(), 2);
  for (const [customer, value] of [["Альфа", "360 ₽"], ["Бета", "3 702 ₽"]]) {
    assert.equal(await textOf(debt.filter({ hasText: customer }).locator(":scope > strong")), value);
  }
  const spent = page.locator(".ledger-spent");
  assert.equal(await spent.count(), 2);
  for (const [title, value] of [["Упаковка", "-300 ₽"], ["Доставка", "-1 300 ₽"]]) {
    assert.equal(await textOf(spent.filter({ hasText: title }).locator("strong")), value);
  }
}

async function deliveries(page) {
  const groups = page.locator("main section").filter({ has: page.locator(".ledger-dispatch") });
  for (const [heading, customers] of [
    ["Можно выдать · 2", [["Альфа", 4], ["Вега", 3]]],
    ["Нужно собрать · 1", [["Гамма", 3]]],
  ]) {
    const rows = groups.filter({ hasText: heading }).locator(".ledger-dispatch");
    assert.equal(await rows.count(), customers.length);
    for (const [name, count] of customers) {
      const row = rows.filter({ hasText: name });
      await row.getByText("Осталось выдать " + count + " шт.", { exact: true }).waitFor();
    }
  }
}

async function reports(page) {
  await facts(page.locator(".ledger-totals"), {
    "Выдано товаров на": "4 387 ₽", "Получено от клиентов": "325 ₽",
    "Нам должны": "4 062 ₽", "Расходы": "1 600 ₽",
  });
  await checkTable(page, issued, 4387);
}

async function references(page, path) {
  const links = page.locator(".ledger-link");
  assert.equal(await links.count(), 4);
  for (const [number, customer, status] of sales.slice(0, 4)) {
    const row = links.filter({ hasText: customer });
    const documents = path === "/documents";
    assert.equal(await textOf(row.locator("strong")), documents ? "Заказ клиента " + number : customer);
    assert.equal(await textOf(row.locator("small")), documents ? customer : "Заказ " + number);
    await row.getByText(status, { exact: true }).waitFor();
  }
  await partialOrder(page, links.filter({ hasText: "Альфа" }));
}

const browser = await chromium.launch({ executablePath: EDGE_PATH, headless: true });
try {
  const page = await browser.newPage({
    baseURL: E2E_BASE_URL, viewport: { width: 1440, height: 900 }, locale: "ru-RU",
    reducedMotion: "reduce", ignoreHTTPSErrors: TEST_SELF_SIGNED === "1", serviceWorkers: "block",
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => failures.push(e.name));
  await page.route("**/*", route => new URL(route.request().url()).origin === E2E_BASE_URL
    ? route.continue() : route.abort());
  await page.goto("/stock");
  await page.getByLabel("Логин", { exact: true }).fill(E2E_LOGIN);
  await page.getByLabel("Пароль", { exact: true }).fill(E2E_PASSWORD).catch(() => {
    throw new Error("Could not fill the password field");
  });
  await button(page, "Войти").click();
  await button(page, "Добавить товар").waitFor();
  await seed(page);

  for (const [path, check] of Object.entries({
    "/": overview, "/stock": stock, "/orders": orders, "/money": money,
    "/deliveries": deliveries, "/reports": reports, "/partners": references, "/documents": references,
  })) {
    try {
      assert.equal((await page.goto(path)).status(), 200);
      await page.locator("main h1").waitFor();
      await check(page, path);
      console.log(path, "OK");
    } catch (error) {
      failures.push(path + " " + error.message);
    }
  }
  await page.keyboard.press("Escape");
  await button(page, "Мой профиль").click();
  await button(page.getByRole("dialog"), "Выйти").click();
  await page.getByLabel("Логин", { exact: true }).waitFor();
  assert.deepEqual(failures, [], "Ledger audit failed\n" + failures.join("\n"));
} finally {
  await browser.close();
}
