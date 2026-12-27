// Run once on a disposable warehouse after live.mjs write. Ships one more unit.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { join } from "node:path";
import { chromium } from "playwright";

const { EDGE_PATH, E2E_BASE_URL = "https://localhost:8444", E2E_LOGIN, E2E_PASSWORD,
  E2E_SCREENSHOTS, TEST_SELF_SIGNED } = process.env;
const origin = new URL(E2E_BASE_URL).origin;
assert.equal(origin, "https://localhost:8444", "Use the isolated local team test instance");
assert.ok(E2E_LOGIN && E2E_PASSWORD, "Set E2E_LOGIN and E2E_PASSWORD");

const unique = randomUUID().slice(0, 8);
const name = "Кладовщик " + unique;
const login = "worker-" + unique;
const password = randomBytes(9).toString("base64url").slice(0, 6);
const browser = await chromium.launch({ executablePath: EDGE_PATH, headless: true });
const errors = [];
const button = (root, label) => root.getByRole("button", { name: label, exact: true });
const field = (root, label) => root.getByLabel(label, { exact: true });

async function fillPassword(root, value) {
  // Playwright's fill diagnostics can otherwise include the input value.
  await field(root, "Пароль").fill(value).catch(() => {
    throw new Error("Could not fill the password field");
  });
}

async function enter(width, user, secret) {
  const page = await browser.newPage({
    baseURL: origin, locale: "ru-RU", reducedMotion: "reduce",
    viewport: { width, height: width === 390 ? 844 : 900 },
    ignoreHTTPSErrors: TEST_SELF_SIGNED === "1",
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => errors.push(e.name));
  await page.route("**/*", route => new URL(route.request().url()).origin === origin
    ? route.continue() : route.abort());
  await page.goto("/");
  await field(page, "Логин").fill(user);
  await fillPassword(page, secret);
  await button(page, "Войти").click();
  return page;
}

// Use the browser cookie jar, including the original HttpOnly session cookie.
async function read(page, path) {
  return page.evaluate(async url => {
    const response = await fetch(url, { cache: "no-store", redirect: "error" });
    return { status: response.status, data: await response.json() };
  }, "/api/v1/" + path);
}

try {
  const owner = await enter(1440, E2E_LOGIN, E2E_PASSWORD);
  const dialog = owner.getByRole("dialog");
  await button(owner, "Сотрудники").click();
  const before = await read(owner, "warehouse");
  assert.equal(before.status, 200);
  assert.equal(before.data.items.length, 1, "Expected the live.mjs write fixture");
  const [order] = before.data.items;
  assert.equal(order.status, "partial");
  assert.equal(order.count - order.sent, 3);

  await button(dialog, "Добавить сотрудника").click();
  await field(dialog, "Имя и фамилия").fill(name);
  await field(dialog, "Логин").fill(login);
  await fillPassword(dialog, password);
  await button(dialog, "Продолжить").click();
  await button(dialog, "Создать учётную запись").click();
  await dialog.getByText(/Учётная запись создана/).waitFor();
  await owner.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  await button(owner, "Поручения").click();
  await dialog.getByRole("combobox", { name: /Исполнитель/ }).selectOption({ label: name });
  await button(dialog, "Назначить").click();
  await owner.getByText(/Поручение сохранено/).waitFor();
  await owner.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  const worker = await enter(390, login, password);
  await worker.getByText("Мои поручения", { exact: true }).first().waitFor();
  const assigned = await read(worker, "warehouse");
  assert.equal(assigned.status, 200);
  assert.deepEqual(Object.keys(assigned.data).sort(), ["tasks", "version"]);
  assert.equal(assigned.data.tasks.length, 1);
  const [task] = assigned.data.tasks;
  assert.equal(task.kind, "ship");
  assert.equal(task.ref, order.id);
  assert.equal(task.count, 3);
  assert.equal((await read(worker, "staff")).status, 403);
  await button(worker, "Выдать товар").click();
  await field(worker, "Количество, шт.").fill("1");
  await button(worker, "Подтвердить выдачу").click();
  await worker.getByText(/Выдано 1 шт\./).waitFor();
  assert.ok(await worker.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (E2E_SCREENSHOTS) await worker.screenshot({
    path: join(E2E_SCREENSHOTS, "team-shipped-390.png"), fullPage: true,
    mask: [worker.locator("input[name=login], input[type=password], .team-identity")],
  });

  const after = await read(owner, "warehouse");
  assert.equal(after.status, 200);
  assert.equal(after.data.items[0].sent, order.sent + 1);
  assert.equal(after.data.items[0].paid, order.paid);
  await button(owner, "Сотрудники").click();
  const member = dialog.getByRole("region", { name, exact: true });
  await button(member, "Отключить доступ").click();
  await button(dialog, "Отключить доступ").click();
  await dialog.getByText(/Доступ отключён\./).waitFor();
  const denied = await read(worker, "warehouse");
  assert.equal(denied.status, 401, "The worker's old session should be revoked");
  assert.equal(denied.data.code, "SESSION_EXPIRED");
  assert.equal((await read(owner, "warehouse")).status, 200);
  await owner.goto("/stock");
  await button(owner,"Исправить остаток").click();
  const current = (await read(owner,"warehouse")).data;
  const beforeQty=current.inventory[0].onHand;
  assert.equal(current.items[0].worker,undefined);
  await field(dialog,"Фактический остаток, шт.").fill("0");
  await field(dialog,"Причина").fill("Проверка пересчёта");
  await button(dialog,"Проверить изменение").click();
  await dialog.getByRole("alert").filter({hasText:/нельзя списать/i}).waitFor();
  await field(dialog,"Фактический остаток, шт.").fill(String(beforeQty-1));
  await button(dialog,"Проверить изменение").click();
  await button(dialog,"Отмена").click();
  assert.equal((await read(owner,"warehouse")).data.version,current.version);
  await button(dialog,"Проверить изменение").click();
  await button(dialog,"Подтвердить изменение").click();
  await dialog.getByText(/Остаток изменён/).waitFor();
  assert.equal((await read(owner,"warehouse")).data.inventory[0].onHand,beforeQty-1);
  await owner.keyboard.press("Escape");
  await button(owner,"История операций").click();
  await dialog.getByText(/Проверка пересчёта/).waitFor();
  await button(dialog,"Доступ").click();
  await dialog.getByText(/Доступ отключён/).waitFor();
  await owner.keyboard.press("Escape");
  await button(owner,"Новый заказ").click();
  await field(dialog,"Клиент").fill("Проверка черновика");
  await button(dialog,"Сохранить черновик").click();
  await button(dialog,"Удалить черновик").click();
  await button(dialog,"Отмена").click();
  assert.equal((await read(owner,"warehouse")).data.items.length,2);
  await button(dialog,"Удалить черновик").click();
  await button(dialog,"Подтвердить удаление").click();
  await dialog.waitFor({state:"hidden"});
  assert.equal((await read(owner,"warehouse")).data.items.length,1);
  // Reactivation must never revive the old session. Password rotation revokes the new one too.
  await button(owner, "Сотрудники").click();
  await button(member, "Вернуть доступ").click();
  await button(dialog, "Вернуть доступ").click();
  await dialog.getByText(/Доступ восстановлен/).waitFor();
  assert.equal((await read(worker,"warehouse")).status,401);
  const reactivated=await enter(390,login,password);
  await reactivated.getByText("Мои поручения",{exact:true}).first().waitFor();
  assert.equal((await read(reactivated,"warehouse")).data.tasks.length,0);
  await button(member,"Сменить пароль").click();
  for(const length of [5,11]){
    await fillPassword(dialog,randomBytes(10).toString("base64url").slice(0,length));
    await button(dialog,"Продолжить").click();
    await dialog.getByRole("alert").filter({hasText:/от 6 до 10/}).waitFor();
  }
  const replacement=randomBytes(10).toString("base64url").slice(0,10);
  await fillPassword(dialog,replacement);
  await button(dialog,"Продолжить").click();
  await button(dialog,"Сохранить пароль").click();
  await dialog.getByText(/Пароль изменён/).waitFor();
  assert.equal((await read(reactivated,"warehouse")).status,401);
  const obsolete=await enter(390,login,password);
  await obsolete.getByRole("alert").filter({hasText:/Не удалось войти/}).waitFor();
  assert.equal((await read(obsolete,"warehouse")).status,401);
  console.log("Reactivation, password lengths and session revocation passed");

  await owner.goto("/purchases");
  await button(owner,"Новая закупка").click();
  await field(owner,"Поставщик").fill("Поставка для сотрудника");
  await owner.getByRole("combobox",{name:/^Товар/}).selectOption("0");
  await field(owner,"Количество, шт.").fill("11");
  await button(owner,"Сохранить закупку").click();
  await owner.getByText("Поставка для сотрудника",{exact:true}).waitFor();
  await button(owner,"Поручения").click();
  await field(dialog,"Найти поручение").fill("Поставка № 2");
  await dialog.getByRole("combobox",{name:/Исполнитель/}).selectOption({label:name});
  await button(dialog,"Назначить").click();
  await dialog.getByText(/Поручение сохранено/).waitFor();
  const receiving=await enter(390,login,replacement);
  await field(receiving,"Поиск товара").fill("№ 2");
  await button(receiving,"Принять товар").click();
  await button(receiving,"Подтвердить приёмку").click();
  await receiving.getByText(/Принято 11 шт/).waitFor();
  assert.equal((await read(receiving,"warehouse")).data.tasks.length,0);
  assert.equal((await read(owner,"warehouse")).data.inventory[0].onHand,beforeQty-1+11);
  await button(receiving,"Выйти").click();
  await field(receiving,"Логин").waitFor();
  console.log("Employee receipt and owner balance passed");
  assert.deepEqual(errors, []);
  console.log("Team access, assignment, partial shipment and session revocation passed");
} finally {
  await browser.close();
}
