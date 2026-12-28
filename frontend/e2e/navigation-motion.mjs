import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

const baseURL = process.env.E2E_BASE_URL || "http://127.0.0.1:3000";
let browser;

before(async () => {
  const options = { headless: true, timeout: 120000 };
  if (process.platform === "win32") options.args = ["--disable-gpu"];
  if (process.env.EDGE_PATH) options.executablePath = process.env.EDGE_PATH;
  else if (process.platform === "win32" && !process.env.PLAYWRIGHT_BROWSERS_PATH) options.channel = "msedge";
  browser = await chromium.launch(options);
});
after(async () => browser?.close());

async function openPage(t, viewport, reducedMotion = "no-preference") {
  const page = await browser.newPage({ baseURL, viewport, reducedMotion });
  t.after(() => page.close());
  page.setDefaultTimeout(Number(process.env.E2E_TIMEOUT_MS || 15000));
  await page.goto("/stock");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await checkPage(page, "/stock", "Товары и склад");
  return page;
}

async function checkPage(page, pathname, name) {
  await page.waitForURL(url => url.pathname === pathname);
  await page.getByRole("heading", { level: 1, name, exact: true }).waitFor();
  await page.locator(`.rail [aria-current="page"][href="${pathname}"]`).waitFor({ state: "attached" });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  assert.equal(overflow, false, `Горизонтальная прокрутка в разделе «${name}»`);
}

async function scrollPage(page, target) {
  const position = await page.evaluate(async y => {
    window.scrollTo(0, y);
    await new Promise(resolve => requestAnimationFrame(resolve));
    return window.scrollY;
  }, target);
  assert.ok(position > 0, "Для проверки восстановления нужна страница длиннее окна");
  return position;
}

test("На обзоре четыре группы, без задержки на каждую карточку", async t => {
  const page = await browser.newPage({ baseURL, viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto("/");
  const groups = await page.evaluate(() => {
    const selectors = [".deck-title h1", ".deck-title time", ".day-shortcuts", ".deck-model", ".day-stats", ".insights"];
    return selectors.map(selector => {
      const style = getComputedStyle(document.querySelector(selector));
      return [style.animationDuration, style.animationDelay];
    });
  });
  assert.deepEqual(groups, ["0s", "0.06s", "0.12s", "0.18s", "0.18s", "0.18s"].map(delay => ["0.45s", delay]));
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal(await page.locator("main").evaluate(el => el.getAnimations({ subtree: true }).length), 0);
});

test("Прямой вход, клавиатура, история и быстрые переходы сохраняют общее меню", async t => {
  const page = await openPage(t, { width: 1280, height: 420 });
  const chrome = await page.evaluateHandle(() => [...document.querySelectorAll(".top, .rail")]);
  const link = name => page.locator(".rail").getByRole("link", { name, exact: true });
  const stockY = await scrollPage(page, 85);
  await link("Сегодня").press("Enter");
  await checkPage(page, "/", "Сегодня");
  await page.locator("main#workspace:focus").waitFor();
  await page.waitForFunction(() => scrollY === 0);
  const homeY = await scrollPage(page, 240);
  await page.goBack();
  await checkPage(page, "/stock", "Товары и склад");
  await page.waitForFunction(y => scrollY === y, stockY);
  await page.goForward();
  await checkPage(page, "/", "Сегодня");
  await page.waitForFunction(y => scrollY === y, homeY);

  await page.locator(".rail").evaluate(nav => {
    for (const path of ["/orders", "/purchases", "/stock", "/stock"]) {
      nav.querySelector(`a[href="${path}"]`).click();
    }
  });
  await checkPage(page, "/stock", "Товары и склад");
  await page.waitForFunction(() => scrollY === 0);
  assert.ok(await chrome.evaluate(nodes => nodes.length === 2 && nodes.every(node => node.isConnected)));
});

for (const motion of ["no-preference", "reduce"]) {
  test(`Мобильное меню и переход по ссылке (${motion})`, async t => {
    const page = await openPage(t, { width: 390, height: 844 }, motion);
    await page.getByRole("button", { name: "Открыть меню" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("link", { name: "Продажи", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await checkPage(page, "/orders", "Продажи");
    await page.locator("main#workspace:focus").waitFor();
    if (motion === "reduce") {
      assert.equal(await page.locator("main").evaluate(el => el.getAnimations({ subtree: true }).length), 0);
    }
  });
}

test("Ссылка к содержимому сохраняет фильтр, раздел и позицию истории", async t => {
  const page = await openPage(t, { width: 1280, height: 420 });
  const filter = page.getByRole("textbox", { name: "Поиск товаров" });
  await filter.fill("BX-120");
  await page.locator("a.skip").press("Enter");
  await page.waitForURL("**/stock#workspace");
  await page.locator("#workspace:focus").waitFor();
  await page.goBack();
  await page.waitForURL("**/stock");
  assert.equal(await filter.inputValue(), "BX-120");
  await page.goForward();
  await page.waitForURL("**/stock#workspace");
  await page.locator('.rail a[href="/orders"]').click();
  await checkPage(page, "/orders", "Продажи");
  await page.goBack();
  await page.waitForURL("**/stock#workspace");
  await checkPage(page, "/stock", "Товары и склад");
});

test("Без API анимаций навигация открывает доступное содержимое", async t => {
  const page = await openPage(t, { width: 1200, height: 700 });
  await page.evaluate(() => { Element.prototype.getAnimations = undefined; });
  await page.locator('.rail a[href="/orders"]').click();
  await checkPage(page, "/orders", "Продажи");
  await page.locator("main#workspace:focus").waitFor();
  assert.ok(await page.locator("main").evaluate(el => !el.inert && getComputedStyle(el).opacity === "1"));
});
